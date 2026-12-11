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

// Конфигурация листов: в каком столбце ФИО и где лежат пары «статус + оценка».
// При изменении структуры таблицы правится только эта конфигурация.
var SHEET_CONFIG = {
    'ПЗ': {
        fioCol: 3,                                        // столбец D
        taskNames: ['ПЗ1','ПЗ2','ПЗ3','ПЗ5','ПЗ6','ПЗ7','ПЗ8'],
        statusCols: [6, 8, 10, 12, 14, 16, 18]            // G, I, K, M, O, Q, S (оценка — соседний справа столбец)
    },
    'ЛР': {
        fioCol: 3,
        taskNames: ['ЛР1','ЛР2','ЛР3','ЛР4','ЛР5','ЛР6','ЛР7'],
        statusCols: [4, 6, 8, 10, 12, 14, 16]             // E, G, I, K, M, O, Q
    }
};

var cache = {};
var cacheTime = {};

function getVal(cell) {
    if (!cell) return '';
    if (cell.v !== undefined && cell.v !== null) return String(cell.v).trim();
    return '';
}

// Разбирает лист целиком: и ФИО, и оценки — за один проход.
// Каждому студенту запоминается номер строки, поэтому пустые строки
// в таблице больше не приводят к «съезжающим» оценкам.
function parseSheet(json, config) {
    var rows = (json.table && json.table.rows) ? json.table.rows : [];
    var students = [];

    for (var i = 1; i < rows.length; i++) {
        var cells = rows[i].c;
        if (!cells) continue;

        var fio = getVal(cells[config.fioCol]);
        if (!fio) continue; // пустая строка или примечание — пропускаем вместе с её данными

        var student = { fio: fio, tasks: {}, rowIndex: i };

        for (var t = 0; t < config.taskNames.length; t++) {
            var col = config.statusCols[t];
            student.tasks[config.taskNames[t]] = {
                status: getVal(cells[col]),
                grade: getVal(cells[col + 1])
            };
        }

        students.push(student);
    }

    return students;
}

// Объединяет листы ПЗ и ЛР по ФИО, сохраняя оценки обоих листов.
function mergeByName(pz, lr) {
    var map = {};

    pz.forEach(function(s) {
        map[s.fio] = { fio: s.fio, tasks: s.tasks || {} };
    });
    lr.forEach(function(s) {
        if (!map[s.fio]) {
            map[s.fio] = { fio: s.fio, tasks: s.tasks || {} };
        } else {
            var merged = map[s.fio];
            for (var taskName in (s.tasks || {})) {
                merged.tasks[taskName] = s.tasks[taskName];
            }
        }
    });

    return Object.keys(map).map(function(fio) { return map[fio]; });
}

function loadGroupData(group) {
    return new Promise(function(resolve) {
        var sheetId = SHEET_IDS[group];
        if (!sheetId) { resolve(null); return; }

        if (cache[group] && cacheTime[group] && (Date.now() - cacheTime[group] < 300000)) {
            console.log('Из кэша: группа ' + group);
            resolve(cache[group]);
            return;
        }

        console.log('Загружаем группу ' + group + '...');

        var url = function(sheetName) {
            return 'https://docs.google.com/spreadsheets/d/' + sheetId + '/gviz/tq?tqx=out:json&sheet=' + sheetName;
        };

        // Оба листа загружаются параллельно
        Promise.all([
            fetch(url('ПЗ')).then(function(r) { return r.text(); }),
            fetch(url('ЛР')).then(function(r) { return r.text(); })
        ]).then(function(results) {
            var pzJson = JSON.parse(results[0].substring(results[0].indexOf('{'), results[0].lastIndexOf('}') + 1));
            var lrJson = JSON.parse(results[1].substring(results[1].indexOf('{'), results[1].lastIndexOf('}') + 1));

            var pzData = parseSheet(pzJson, SHEET_CONFIG['ПЗ']);
            var lrData = parseSheet(lrJson, SHEET_CONFIG['ЛР']);
            console.log('ПЗ загружено: ' + pzData.length + ' студентов; ЛР: ' + lrData.length);

            var merged = mergeByName(pzData, lrData);
            cache[group] = merged;
            cacheTime[group] = Date.now();
            resolve(merged);
        }).catch(function(err) {
            console.error('Ошибка:', err);
            resolve(cache[group] || null);
        });
    });
}

// Ищет студента по фамилии в уже загруженных данных.
// Данные полные (с оценками), поэтому повторная загрузка таблицы не нужна.
function findStudentByName(name, students) {
    if (!students) return Promise.resolve(null);
    var search = name.toLowerCase().replace(/\s+/g, ' ').trim();

    for (var i = 0; i < students.length; i++) {
        var sName = students[i].fio.toLowerCase().replace(/\s+/g, ' ').trim();
        if (sName === search || sName.includes(search) || search.includes(sName)) {
            return Promise.resolve(students[i]);
        }
    }
    return Promise.resolve(null);
}

function getStudentSheetData(studentName, group) {
    return loadGroupData(group).then(function(students) {
        return findStudentByName(studentName, students);
    });
}

window.GoogleSheets = {
    loadGroupData: loadGroupData,
    getStudentSheetData: getStudentSheetData
};
