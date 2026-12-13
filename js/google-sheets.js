/**
 * google-sheets.js — интеграция с Google Таблицами (v5)
 *
 * Структура листов «ПЗ» и «ЛР» (единая для всех групп):
 *   шапка — строка, где в 4-м столбце «Номер ПЗ/ЛР Студент»,
 *   студенты — строки ниже. ФИО — столбец D, далее пары ячеек
 *   [статус][итоговая оценка] на каждую работу.
 *   Столбец B — «Автом на Д/З» (да/нет), столбец C — «Допуск к Д/З» (ДОП/НЕДОП).
 * Статус: «н» — не был (пропуск, считается навсегда), «2» — был, но не сдал
 *   в срок (двойка остаётся навсегда и входит в средний балл).
 * Чтение через gviz CSV: отдаёт ВСЕ колонки, включая полностью пустые пары —
 * работы не пропадают.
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

// ---------- CSV ----------

function parseCSV(text) {
    var rows = [], row = [], cur = '', inQ = false;
    for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (inQ) {
            if (ch === '"') {
                if (text[i + 1] === '"') { cur += '"'; i++; }
                else inQ = false;
            } else cur += ch;
        } else {
            if (ch === '"') inQ = true;
            else if (ch === ',') { row.push(cur); cur = ''; }
            else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
            else if (ch !== '\r') cur += ch;
        }
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
}

// ---------- разбор листа ----------

function normalizeStatus(raw) {
    var s = String(raw || '').trim().toLowerCase();
    if (s === 'н' || s === 'h') return 'н'; // латинская h тоже «н»
    if (s === '2') return '2';
    return '';
}

function parseGrade(raw) {
    var s = String(raw || '').trim().toLowerCase().replace(',', '.');
    if (s === 'н' || s === 'h') return { grade: null, status: 'н' };
    if (/^\d+(\.\d+)?$/.test(s)) return { grade: parseFloat(s), status: null };
    return { grade: null, status: null };
}

// «Октябрь 1\n29.09» -> { num: '1', date: '29.09' }
function taskLabel(raw, prefix) {
    var lines = String(raw).split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
    var num = null, date = '';
    for (var i = 0; i < lines.length; i++) {
        var toks = lines[i].split(/\s+/);
        for (var j = toks.length - 1; j >= 0; j--) {
            if (/^\d+$/.test(toks[j])) { num = toks[j]; break; }
        }
        if (num !== null) {
            if (i + 1 < lines.length) date = lines[i + 1];
            break;
        }
    }
    if (num === null) return null;
    return prefix + ' ' + num + (date ? ' (' + date + ')' : '');
}

function parseSheetCSV(rows, prefix) {
    if (!rows.length) return [];

    // строка заголовков: в 4-м столбце — «Номер ПЗ/ЛР Студент»
    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 5); i++) {
        if (rows[i].length > 3 && String(rows[i][3]).toLowerCase().indexOf('студент') !== -1) {
            headerIdx = i; break;
        }
    }
    if (headerIdx < 0) headerIdx = 0;
    var header = rows[headerIdx];

    // пары работ: непустые подписи с номером, до столбцов «сред/проп/Осталось»
    var pairCols = [];
    for (var c = 4; c < header.length; c++) {
        var lab = header[c] || '';
        var low = lab.toLowerCase();
        if (low.indexOf('сред') !== -1 || low.indexOf('проп') !== -1 || low.indexOf('осталось') !== -1) break;
        var name = taskLabel(lab, prefix);
        if (name) pairCols.push({ col: c, name: name });
    }

    var students = [];
    for (var r = headerIdx + 1; r < rows.length; r++) {
        var row = rows[r];
        var fio = row.length > 3 ? String(row[3]).trim() : '';
        if (!fio) continue; // пустые строки пропускаем целиком

        var tasks = [];
        for (var k = 0; k < pairCols.length; k++) {
            var col = pairCols[k].col;
            var status = normalizeStatus(row[col]);
            var pg = parseGrade(row[col + 1]);
            if (pg.status === 'н') status = 'н'; // «н» могла попасть и в ячейку оценки
            tasks.push({ name: pairCols[k].name, status: status, grade: pg.grade });
        }

        var student = {
            fio: fio,
            tasks: tasks,
            // столбцы B и C: автомат и допуск
            avtom: row.length > 1 ? String(row[1] || '').trim() : '',
            dopusk: row.length > 2 ? String(row[2] || '').trim() : ''
        };
        students.push(student);
    }
    return students;
}

// устаревшая обёртка (на случай внешних вызовов)
function parseStudents() { return []; }

function mergeByName(pz, lr) {
    var map = {};
    pz.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [], avtom: s.avtom || '', dopusk: s.dopusk || '' };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
        if (s.avtom) map[s.fio].avtom = s.avtom;
        if (s.dopusk) map[s.fio].dopusk = s.dopusk;
    });
    lr.forEach(function(s) {
        if (!map[s.fio]) map[s.fio] = { fio: s.fio, tasks: [], avtom: s.avtom || '', dopusk: s.dopusk || '' };
        map[s.fio].tasks = map[s.fio].tasks.concat(s.tasks);
        if (s.avtom) map[s.fio].avtom = s.avtom;
        if (s.dopusk) map[s.fio].dopusk = s.dopusk;
    });
    return Object.keys(map).map(function(f) { return map[f]; });
}

/**
 * Статистика студента — сверена с формулами таблицы:
 *   avg    — средний балл = среднее по всем числовым ячейкам строки
 *            (итоговые оценки + «2» из статусных), округление до 1 знака;
 *   done   — сдано работ: итоговая оценка 3 и выше;
 *   debts  — долги («Осталось сдать работ»): итоговой оценки нет или ниже 3;
 *   misses — пропуски: количество «н» (навсегда).
 */
function computeStats(tasks) {
    var grades = [], done = 0, misses = 0, debts = 0;
    tasks.forEach(function(t) {
        if (t.grade !== null && t.grade !== undefined) grades.push(t.grade);
        if (t.status === '2') grades.push(2); // двойка остаётся навсегда
        if (t.status === 'н') misses++;
        if (t.grade !== null && t.grade !== undefined && t.grade >= 3) done++;
        else debts++;
    });
    return {
        avg: grades.length ? Math.round(grades.reduce(function(a, b) { return a + b; }, 0) / grades.length * 10) / 10 : null,
        done: done,
        passed: done,
        total: tasks.length,
        debts: debts,
        misses: misses
    };
}

function fetchSheetCSV(sheetId, name) {
    var url = 'https://docs.google.com/spreadsheets/d/' + sheetId + '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(name);
    return fetch(url)
        .then(function(r) { return r.text(); })
        .then(function(text) { return parseCSV(text); });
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
            fetchSheetCSV(sheetId, 'ПЗ'),
            fetchSheetCSV(sheetId, 'ЛР')
        ])
            .then(function(res) {
                var pzData = parseSheetCSV(res[0], 'ПЗ');
                var lrData = parseSheetCSV(res[1], 'ЛР');
                console.log('ПЗ: ' + pzData.length + ' студентов, работ: ' + (pzData[0] ? pzData[0].tasks.length : 0) +
                    '; ЛР: ' + lrData.length + ' студентов, работ: ' + (lrData[0] ? lrData[0].tasks.length : 0));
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
 * Данные студента: loadFullStudentData(group, fio) или (group, index, fio)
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
            stats: computeStats(s.tasks),
            dopusk: s.dopusk || '',
            avtom: s.avtom || '',
            // псевдонимы на случай, если страница ждёт старые имена полей
            dop: s.dopusk || '',
            avtomat: s.avtom || ''
        };
    });
}

// алиас под прежнее имя
function getStudentSheetData(group, fio) {
    return loadFullStudentData(group, fio);
}
