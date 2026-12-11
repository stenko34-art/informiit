/**
 * auth.js (версия 3)
 * checkAuth() НИЧЕГО не перенаправляет — только возвращает сеанс или null.
 * Перенаправления делают сами страницы (один раз, через location.replace).
 */
function checkAuth() {
    var saved = sessionStorage.getItem('currentUser');
    if (!saved) return null;
    try {
        return JSON.parse(saved);
    } catch (e) {
        sessionStorage.removeItem('currentUser');
        return null;
    }
}

function logout() {
    sessionStorage.removeItem('currentUser');
    location.replace('index.html');
}

function doLogout() {
    logout();
}
