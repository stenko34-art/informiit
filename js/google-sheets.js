/**
 * google-sheets.js — интеграция с Google Таблицами (версия 3)
 *
 * Структура листов «ПЗ» и «ЛР» (после упрощения, единая для всех групп):
 *   строка 1 — общая шапка (месяцы, объединённые ячейки),
 *   строка 2 — заголовки работ («1\n29.09») и итоговые столбцы (сред / проп / Осталось сдать работ),
 *   строка 3+ — студенты.
 * Столбцы: A — №, B — Автом, C — Допуск, D — ФИО,
 *   далее на каждую работу пара ячеек: [статус][итоговая оценка].
 *
 * Семантика (сверена с формулами таблицы):
 *   «н» в статусной ячейке — пропуск (остаётся навсегда, в средний балл не входит);
 *   «2» в статусной ячейке — двойка (остаётся навсегда, входит в средний балл);
 *   число в итоговой ячейке — работа сдана с этой оценкой;
 *   пусто в итоговой ячейке (без «н») — долг (учитывается в «Осталось сдать работ»).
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

// слова в заголовках итоговых столбцов, до которых читаем работы
var STOP_HEADERS = ['сред', 'проп', 'осталось'];

function getVal(cell) {
    if (!cell) return '';
    if (cell.v !== undefined && cell.v !== null) return cell.v;
    if (cell.f) return cell.f;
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

function toNumber(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number' && isFinite(v)) return v;
    var s = String(v).trim().replace(',', '.');
    if (s !== '' && !isNaN(parseFloat(s)) && isFinite(parseFloat(s))) return parseFloat(s);
    return null;
}

// '1\n29.09' -> 'ПЗ 1 (29.09)'
function taskTitle(label, prefix) {
    var parts = String(label).trim().split('\n');
    var num = String(parts[0] || '').trim();
    var date = String(parts[1] || '').trim();
    return prefix + ' ' + num + (date ? ' (' + date + ')' : '');
}

/**
 * Разбор листа целиком. Строка заголовков ищется по слову «Студент» в столбце D,
 * поэтому парсинг не зависит от числа строк шапки.
 * Работы определяются по заголовкам: пара колонок [статус][оценка] или одиночная колонка.
 */
function parseSheet(json, prefix) {
    var rows = json.table && json.table.rows ? json.table.rows : [];
    if (!rows.length) return [];

    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 5); i++) {
        var c3 = rows[i].c && rows[i].c[3] ? String(getVal(rows[i].c[3])) : '';
        if (c3.toLowerCase().indexOf('студент') !== -1) { headerIdx = i; break; }
    }
    var header = headerIdx >= 0 ? rows[headerIdx].c : null;
    var firstStudent = headerIdx >= 0 ? headerIdx + 1 : 2;
    if (headerIdx < 0) console.warn('Строка заголовков не найдена, начинаем со строки 3');

    // столбцы работ — по заголовкам, до столбцов «сред / проп / осталось»
    var pairCols = [];
    var limit = header ? header.length : 40;
    for (var c = 4; c < limit; c++) {
        var label = header && header[c] ? String(getVal(header[c])).trim() : '';
        if (!label) continue;
        var low = label.toLowerCase();
        var stop = false;
        for (var s = 0; s < STOP_HEADERS.length; s++) {
            if (low.indexOf(STOP_HEADERS[s]) !== -1) { stop = true; break; }
        }
        if (stop) break;

        // если в СЛЕДУЮЩЕМ столбце есть свой заголовок — это одиночная колонка
        // (значение-оценка в той же ячейке); иначе пара [статус][оценка]
        var nextLabel = header && header[c + 1] ? String(getVal(header[c + 1])).trim() : '';
        var nextIsStop = false;
        var nextLow = nextLabel.toLowerCase();
        for (var s2 = 0; s2 < STOP_HEADERS.length; s2++) {
            if (nextLow.indexOf(STOP_HEADERS[s2]) !== -1) { nextIsStop = true; break; }
        }
        var single = nextLabel !== '' || nextIsStop;
        pairCols.push({ col: c, name: taskTitle(label, prefix), single: single });
    }

    var students = [];
    for (var r = firstStudent; r < rows.length; r++) {
        var cells = rows[r].c;
        if (!cells) continue;
        var fio = cells[3] ? String(getVal(cells[3])).trim() : '';
        if (!fio) continue; // пустые строки пропускаем целиком

        var tasks = [];
        for (var k = 0; k < pairCols.length; k++) {
            var pc = pairCols[k];
            var status = '';
            var grade = null;
            if (pc.single) {
                grade = toNumber(cells[pc.col] ? getVal(cells[pc.col]) : null);
                var sv = cells[pc.col] ? String(getVal(cells[pc.col])).trim().toLowerCase() : '';
                if (sv === 'н' || sv === 'h') status = 'н';
            } else {
                status = normalizeStatus(cells[pc.col] ? getVal(cells[pc.col]) : '');
                grade = toNumber(cells[pc.col + 1] ? getVal(cells[pc.col + 1]) : null);
                // «н» могла попасть и в ячейку оценки
                if (grade === null) {
                    var gv = cells[pc.col + 1] ? String(getVal(cells[pc.col + 1])).trim().toLowerCase() : '';
                    if (gv === 'н' || gv === 'h') status = 'н';
                }
            }
            tasks.push({ name: pc.name, status: status, grade: grade });
        }
        var st = { fio: fio, tasks: tasks };
        st.auto = cells[1] ? String(getVal(cells[1])).trim() : '';
        st.dopusk = cells[2] ? String(getVal(cells[2])).trim() : '';
        students.push(st);
    }
    return students;
}

function mergeByName(pz, lr) {
    var map = {};
    pz.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [], auto: s.auto, dopusk: s.dopusk };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
    });
    lr.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [], auto: '', dopusk: '' };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
    });
    return Object.keys(map).map(function(f) { return map[f]; });
}

/**
 * Статистика студента — формулы сверены с листом таблицы:
 *   avg     — средний балл: все числовые ячейки строки (итоговые оценки + двойки из статусных);
 *   misses  — пропуски: все «н»;
 *   debts   — долги: работы без числовой итоговой оценки (кроме «н»);
 *   passed  — работы с итоговой оценкой.
 */
function computeStats(tasks) {
    var grades = [], passed = 0, misses = 0, debts = 0;
    tasks.forEach(function(t) {
        if (t.grade !== null && t.grade !== undefined) {
            passed++;
            grades.push(t.grade);
        } else if (t.status !== 'н') {
            debts++;
        }
        if (t.status === 'н') misses++;
        if (t.status === '2') grades.push(2); // двойка остаётся навсегда
    });
    return {
        total: tasks.length,
        passed: passed,
        debts: debts,
        misses: misses,
        avg: grades.length ? Math.round(grades.reduce(function(a, b) { return a + b; }, 0) / grades.length * 10) / 10 : null
    };
}

function fetchSheet(sheetId, name) {
    var url = 'https://docs.google.com/spreadsheets/d/' + sheetId +
        '/gviz/tq?tqx=out:json&headers=0&sheet=' + encodeURIComponent(name);
    return fetch(url)
        .then(function(r) { return r.text(); })
        .then(function(text) {
            return JSON.parse(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1));
        });
}

function loadGroupData(group, force) {
    return new Promise(function(resolve) {
        var sheetId = SHEET_IDS[group];
        if (!sheetId) { resolve(null); return; }

        if (!force && cache[group] && cacheTime[group] && (Date.now() - cacheTime[group] < CACHE_TTL)) {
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
        if (sName.indexOf(search) !== -1 || search.indexOf(sName) !== -1) return students[i];
    }
    return null;
}

/**
 * Данные студента: { fio, group, tasks, stats, auto, dopusk }
 */
function loadFullStudentData(group, fio) {
    return loadGroupData(group).then(function(students) {
        if (!students) return null;
        var s = findStudentByName(fio, students);
        if (!s) return null;
        return {
            fio: s.fio,
            group: group,
            tasks: s.tasks,
            auto: s.auto,
            dopusk: s.dopusk,
            stats: computeStats(s.tasks)
        };
    });
}
