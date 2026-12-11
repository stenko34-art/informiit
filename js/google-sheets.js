/**
 * google-sheets.js — интеграция с Google Таблицами.
 *
 * Структура листов «ПЗ» и «ЛР» (единая для всех групп):
 *   строка 1 — общая шапка, строка 2 — заголовки работ,
 *   строка 3+ — студенты.
 * Столбцы: A — №, B — Автом, C — Допуск, D — ФИО,
 *   далее на каждую работу пара ячеек: [статус][итоговая оценка].
 *
 * Семантика (сверена с формулами таблицы):
 *   «н» в статусной ячейке — пропуск, считается навсегда;
 *   «2» в статусной ячейке — двойка навсегда входит в средний балл;
 *   итоговая оценка (число) — работа сдана;
 *   нет числа — долг.
 */

var SHEET_IDS = {
    '101': '1e4fcZ6J6fHfsvb6xca8lP5AwSRT2t7b02GcHEZfTmwU',
    '102': '1AeNAFAkY1EDD4NfVUmk04j2nqZK3l2ltdXuDNX6bB-Q',
    '103': '1LSe4uS98lWDNyjigS028Kn4lV42u7N2DUjyJo3y3RHc',
    '104': '1Z8uVSazOeBtclHgIBsYEBFCD_RikTjPzQyjyAZF2t3Y',
    '105': '1Zga2Kn2BjzL1RCidFiNDbDtQF7IbLZzdZ8AE7AXM9fw',
    '106': '1fNXJCnmJ_szR50v2RfPKx_xR2gHDL44hr7SxHI1oLgo',
    '107': '1m-D6b57CdSPDEw6vcevvVMB4twmJReLa8xS4qyMFJ2Y',
    '108': '1qwWCSk-EDVq1amZ3Hn8fKsJULBkthr8lr9_x68vjlsY'
};

var CACHE_TTL = 300000; // 5 минут
var _sheetCache = {};
var _sheetCacheTime = {};

var STOP_HEADERS = ['сред', 'проп', 'осталось'];

function getVal(cell) {
    if (!cell) return '';
    if (cell.v === null || cell.v === undefined) return '';
    return String(cell.v).trim();
}

/* статус ячейки: 'н' | '2' | '' */
function normalizeStatus(v) {
    var s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
    if (s === 'н' || s === 'h') return 'н'; // латинскую h тоже считаем
    if (s === '2') return '2';
    return '';
}

/* строка -> число или null */
function toGrade(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = parseFloat(String(v).replace(',', '.'));
    return isNaN(n) ? null : n;
}

/* '1\n29.09' -> 'ПЗ 1 (29.09)' */
function taskTitle(label, prefix) {
    var parts = String(label).split('\n');
    var num = parts[0] ? parts[0].trim() : '';
    var date = parts.length > 1 ? parts[1].trim() : '';
    return prefix + ' ' + num + (date ? ' (' + date + ')' : '');
}

/**
 * Разбор листа целиком. Столбцы работ определяются по строке заголовков,
 * поэтому число работ не зашито в код. ФИО и оценки читаются за один
 * проход по строке — пустые строки пропускаются целиком, привязки
 * «оценки по номеру в списке» нет в принципе.
 */
function parseSheet(json, prefix) {
    var rows = json.table && json.table.rows ? json.table.rows : [];
    if (!rows.length) return [];

    // ищем строку заголовков (в столбце D — «Номер ПЗ/ЛР Студент»)
    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 5); i++) {
        var probe = rows[i].c && rows[i].c[3] ? getVal(rows[i].c[3]).toLowerCase() : '';
        if (probe.indexOf('студент') !== -1) { headerIdx = i; break; }
    }
    if (headerIdx < 0) headerIdx = Math.min(1, rows.length - 1);
    var header = rows[headerIdx].c;
    var firstRow = headerIdx + 1;

    // столбцы пар работ — по заголовкам, до столбцов «сред/проп/осталось»
    var pairCols = [];
    var limit = header ? header.length : 0;
    for (var c = 4; c < limit; c++) {
        var label = header[c] ? getVal(header[c]) : '';
        if (!label) continue;
        var low = label.toLowerCase();
        var stop = false;
        for (var s = 0; s < STOP_HEADERS.length; s++) {
            if (low.indexOf(STOP_HEADERS[s]) !== -1) { stop = true; break; }
        }
        if (stop) break;
        pairCols.push({ col: c, name: taskTitle(label, prefix) });
    }

    var students = [];
    for (var r = firstRow; r < rows.length; r++) {
        var cells = rows[r].c;
        if (!cells) continue;
        var fio = cells[3] ? getVal(cells[3]) : '';
        if (!fio) continue; // пустые строки пропускаем вместе с данными

        var tasks = [];
        for (var k = 0; k < pairCols.length; k++) {
            var a = cells[pairCols[k].col] ? getVal(cells[pairCols[k].col]) : '';
            var b = cells[pairCols[k].col + 1] ? getVal(cells[pairCols[k].col + 1]) : '';
            var status = normalizeStatus(a);
            var grade = toGrade(b);
            // «н» могла попасть и во вторую ячейку пары
            if (grade === null && normalizeStatus(b) === 'н') status = 'н';
            tasks.push({ name: pairCols[k].name, status: status, grade: grade });
        }
        students.push({
            fio: fio,
            auto: cells[1] ? getVal(cells[1]) : '',
            dopusk: cells[2] ? getVal(cells[2]) : '',
            tasks: tasks
        });
    }
    return students;
}

/**
 * Статистика студента — формулы сверены с листом таблицы:
 *   avg     — все итоговые оценки + двойки из статусных ячеек;
 *   misses  — количество «н» (навсегда);
 *   debts   — работы без числовой итоговой оценки;
 *   passed  — работы с итоговой оценкой.
 */
function computeStats(tasks) {
    var grades = [], passed = 0, debts = 0, misses = 0;
    for (var i = 0; i < tasks.length; i++) {
        var t = tasks[i];
        if (t.grade !== null) { passed++; grades.push(t.grade); }
        else { debts++; }
        if (t.status === '2') grades.push(2); // двойка остаётся навсегда
        if (t.status === 'н') misses++;       // «н» остаётся навсегда
    }
    var avg = grades.length
        ? Math.round(grades.reduce(function(a, b) { return a + b; }, 0) / grades.length * 100) / 100
        : null;
    return { total: tasks.length, passed: passed, debts: debts, misses: misses, avg: avg };
}

function fetchSheet(sheetId, name) {
    var url = 'https://docs.google.com/spreadsheets/d/' + sheetId +
        '/gviz/tq?tqx=out:json&sheet=' + encodeURIComponent(name) + '&r=' + Date.now();
    return fetch(url)
        .then(function(r) { return r.text(); })
        .then(function(text) {
            return JSON.parse(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1));
        });
}

/**
 * Загрузка группы: оба листа параллельно, один запрос за раз.
 * force = true — игнорировать кэш (кнопка «Обновить»).
 */
function loadGroupData(group, force) {
    return new Promise(function(resolve) {
        var sheetId = SHEET_IDS[group];
        if (!sheetId) { resolve(null); return; }

        if (!force && _sheetCache[group] && _sheetCacheTime[group] &&
            (Date.now() - _sheetCacheTime[group] < CACHE_TTL)) {
            resolve(_sheetCache[group]);
            return;
        }

        Promise.all([
            fetchSheet(sheetId, 'ПЗ'),
            fetchSheet(sheetId, 'ЛР')
        ])
            .then(function(res) {
                var pz = parseSheet(res[0], 'ПЗ');
                var lr = parseSheet(res[1], 'ЛР');

                var map = {};
                pz.forEach(function(s) {
                    map[s.fio] = { fio: s.fio, auto: s.auto, dopusk: s.dopusk, tasks: s.tasks.slice() };
                });
                lr.forEach(function(s) {
                    if (!map[s.fio]) {
                        map[s.fio] = { fio: s.fio, auto: s.auto, dopusk: s.dopusk, tasks: s.tasks.slice() };
                    } else {
                        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
                    }
                });
                var merged = Object.keys(map).map(function(k) { return map[k]; });
                merged.sort(function(a, b) { return a.fio.localeCompare(b.fio, 'ru'); });

                _sheetCache[group] = merged;
                _sheetCacheTime[group] = Date.now();
                resolve(merged);
            })
            .catch(function(err) {
                console.error('Ошибка загрузки группы ' + group + ':', err);
                resolve(_sheetCache[group] || null);
            });
    });
}

function findStudentByName(name, students) {
    if (!students) return null;
    var search = String(name).toLowerCase().replace(/\s+/g, ' ').trim();
    for (var i = 0; i < students.length; i++) {
        var sName = String(students[i].fio).toLowerCase().replace(/\s+/g, ' ').trim();
        if (sName === search) return students[i];
        if (sName.indexOf(search) !== -1 || search.indexOf(sName) !== -1) return students[i];
    }
    return null;
}
