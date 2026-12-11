/**
 * google-sheets.js — интеграция с Google Таблицами
 *
 * Структура листов «ПЗ» и «ЛР» (единая для всех групп):
 *   строка 1 — общая шапка (объединённая),
 *   строка 2 — заголовки работ (например «1\n29.09») и итоговые столбцы (сред/проп/Осталось),
 *   строка 3+ — студенты.
 * Столбцы: A — №, B — Автом, C — Допуск, D — ФИО,
 *   далее на каждую работу пара ячеек: [статус][итоговая оценка].
 * Статус: «н» — не был (пропуск), «2» — был, но не сдал в срок (двойка
 *   остаётся навсегда и входит в средний балл), пусто — сдал вовремя.
 * Семантика подсчётов сверена с формулами таблицы (сред/проп/Осталось сдать работ).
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
var cache = {};
var cacheTime = {};

// слова в заголовках итоговых столбцов, до которых читаем пары работ
var STOP_HEADERS = ['сред', 'проп', 'осталось'];

function getVal(cell) {
    if (!cell) return '';
    if (cell.v !== undefined && cell.v !== null) return cell.v;
    if (cell.f) return '';
    return '';
}

// статус ячейки: 'н' | '2' | ''
function normalizeStatus(v) {
    if (v === null || v === undefined || v === '') return '';
    var s = String(v).trim().toLowerCase();
    if (s === 'н' || s === 'h') return 'н'; // латинскую h тоже считаем
    if (s === '2') return '2';
    return '';
}

function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
}

// '1\n29.09' -> 'ПЗ 1 (29.09)'
function taskTitle(label, prefix) {
    var parts = String(label).split('\n');
    var num = String(parts[0] || '').trim();
    var date = String(parts[1] || '').trim();
    return prefix + ' ' + num + (date ? ' (' + date + ')' : '');
}

/**
 * Разбор листа целиком: задания определяются по строке заголовков,
 * поэтому число работ не зашито в код — таблица может отличаться у групп.
 */
function parseSheet(json, prefix) {
    var rows = json.table && json.table.rows ? json.table.rows : [];
    if (!rows.length) return [];

    // ищем строку заголовков (в столбце D — «Номер ПЗ/ЛР Студент»)
    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 3); i++) {
        var probe = rows[i].c && rows[i].c[3] ? String(getVal(rows[i].c[3])) : '';
        if (probe.toLowerCase().indexOf('студент') !== -1) { headerIdx = i; break; }
    }
    var header = headerIdx >= 0 ? rows[headerIdx].c : null;
    var firstStudent = headerIdx >= 0 ? headerIdx + 1 : 0;
    if (headerIdx < 0) console.warn('Строка заголовков не найдена, пары колонок берутся по данным');

    // столбцы пар работ — по заголовкам, до столбцов «сред/проп/осталось»
    var pairCols = [];
    var limit = header ? header.length : (rows[0].c ? rows[0].c.length : 0);
    for (var c = 4; c < limit; c++) {
        var label = header && header[c] ? String(getVal(header[c])) : '';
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
    for (var r = firstStudent; r < rows.length; r++) {
        var cells = rows[r].c;
        if (!cells) continue;
        var fio = cells[3] ? String(getVal(cells[3])).trim() : '';
        if (!fio) continue; // пустые строки пропускаем целиком

        var tasks = [];
        for (var k = 0; k < pairCols.length; k++) {
            var a = cells[pairCols[k].col] ? getVal(cells[pairCols[k].col]) : '';
            var b = cells[pairCols[k].col + 1] ? getVal(cells[pairCols[k].col + 1]) : '';
            var grade = isNumber(b) ? b : (b !== '' && !isNaN(parseFloat(b)) ? parseFloat(b) : null);
            var status = normalizeStatus(a);
            // «н» могла попасть и во вторую ячейку пары
            if (grade === null && String(b).toLowerCase() === 'н') status = 'н';
            tasks.push({ name: pairCols[k].name, status: status, grade: grade });
        }
        students.push({ fio: fio, tasks: tasks });
    }
    return students;
}

// устаревшая обёртка: список фамилий листа (на случай внешних вызовов)
function parseStudents(json) {
    return parseSheet(json, '').map(function(s) { return { fio: s.fio, tasks: {} }; });
}

function mergeByName(pz, lr) {
    var map = {};
    pz.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [] };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
    });
    lr.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [] };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
    });
    return Object.keys(map).map(function(f) { return map[f]; });
}

/**
 * Статистика студента — формулы сверены с листом таблицы:
 *   avg    — средний балл: все итоговые оценки + двойки из статусных ячеек;
 *   misses — пропуски: количество «н»;
 *   debts  — долги: работы без числовой итоговой оценки;
 *   passed — работы с итоговой оценкой.
 */
function computeStats(tasks) {
    var grades = [], passed = 0, misses = 0, debts = 0;
    tasks.forEach(function(t) {
        if (t.grade !== null && t.grade !== undefined) { passed++; grades.push(t.grade); }
        else debts++;
        if (t.status === '2') grades.push(2); // двойка остаётся навсегда
        if (t.status === 'н') misses++;
    });
    return {
        avg: grades.length ? Math.round(grades.reduce(function(a, b) { return a + b; }, 0) / grades.length * 100) / 100 : null,
        passed: passed,
        debts: debts,
        misses: misses
    };
}

function fetchSheet(sheetId, name) {
    var url = 'https://docs.google.com/spreadsheets/d/' + sheetId + '/gviz/tq?tqx=out:json&sheet=' + encodeURIComponent(name);
    return fetch(url)
        .then(function(r) { return r.text(); })
        .then(function(text) {
            var json = JSON.parse(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1));
            return json;
        });
}

function loadGroupData(group) {
    return new Promise(function(resolve) {
        var sheetId = SHEET_IDS[group];
        if (!sheetId) { resolve(null); return; }

        if (cache[group] && cacheTime[group] && (Date.now() - cacheTime[group] < CACHE_TTL)) {
            console.log('Из кэша: группа ' + group);
            resolve(cache[group]);
            return;
        }

        console.log('Загружаем группу ' + group + '...');
        Promise.all([
            fetchSheet(sheetId, 'ПЗ'),
            fetchSheet(sheetId, 'ЛР')
        ])
            .then(function(res) {
                var pzData = parseSheet(res[0], 'ПЗ');
                var lrData = parseSheet(res[1], 'ЛР');
                console.log('ПЗ: ' + pzData.length + ' студентов, ЛР: ' + lrData.length);
                var merged = mergeByName(pzData, lrData);
                cache[group] = merged;
                cacheTime[group] = Date.now();
                resolve(merged);
            })
            .catch(function(err) {
                console.error('Ошибка загрузки группы ' + group + ':', err);
                resolve(cache[group] || null);
            });
    });
}

function findStudentByName(name, students) {
    if (!students) return null;
    var search = String(name).toLowerCase().replace(/\s+/g, ' ').trim();
    for (var i = 0; i < students.length; i++) {
        var sName = String(students[i].fio).toLowerCase().replace(/\s+/g, ' ').trim();
        if (sName === search) return students[i];
        if (sName.includes(search) || search.includes(sName)) return students[i];
    }
    return null;
}

/**
 * Данные студента: и по фамилии, и по индексу (для совместимости).
 * loadFullStudentData(group, fio) или loadFullStudentData(group, index, fio)
 */
function loadFullStudentData(group, a, b) {
    var fio = (typeof a === 'number' && b) ? b : a;
    return loadGroupData(group).then(function(students) {
        if (!students) return null;
        var s = findStudentByName(fio, students);
        if (!s) return null;
        return {
            fio: s.fio,
            group: group,
            tasks: s.tasks,
            stats: computeStats(s.tasks)
        };
    });
}

// алиас под прежнее имя
function getStudentSheetData(group, fio) {
    return loadFullStudentData(group, fio);
}
