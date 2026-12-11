/**
 * auth.js — проверка сеанса и сохранение результатов тренажёров.
 * checkAuth() только ВОЗВРАЩАЕТ пользователя или null — сама никуда
 * не перенаправляет, чтобы не создавать циклов переадресации.
 */
function checkAuth() {
    var saved = sessionStorage.getItem('currentUser');
    if (!saved) return null;
    try {
        return JSON.parse(saved);
    } catch (e) {
        return null;
    }
}

function logout() {
    sessionStorage.removeItem('currentUser');
    window.location.href = 'index.html';
}

/* Сохранение результата тренажёра (лучший результат не перезаписывается) */
function saveTaskResult(login, taskId, score, maxScore) {
    var saved = localStorage.getItem('itResults');
    var resultsData = {};
    if (saved) {
        try { resultsData = JSON.parse(saved); } catch (e) {}
    }
    if (!resultsData[login]) resultsData[login] = { tasks: {} };
    var existing = resultsData[login].tasks[taskId];
    if (existing && existing.score >= score) return false;
    resultsData[login].tasks[taskId] = {
        score: score,
        max: maxScore,
        percent: Math.round(score / maxScore * 100),
        date: new Date().toISOString()
    };
    localStorage.setItem('itResults', JSON.stringify(resultsData));
    return true;
}

function getTaskResult(login, taskId) {
    var saved = localStorage.getItem('itResults');
    if (!saved) return null;
    try {
        var data = JSON.parse(saved);
        if (data[login] && data[login].tasks && data[login].tasks[taskId]) {
            return data[login].tasks[taskId];
        }
        return null;
    } catch (e) {
        return null;
    }
}
