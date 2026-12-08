/**
 * Fork-owned: decides whether `installUnhandledRejectionReporting()`
 * (src/plugins/interopApi.js) should toast an unhandled rejection.
 *
 * Errors made by `$throw` in src/services/request.js carry `status` and
 * `endpoint`. `$throw` has already chosen whether to toast them: it shows
 * real API failures and hides expected ones (a 404 on `groups/<id>`, a
 * bailed repeat GET, ...). They still reach this handler unhandled because
 * `request()` attaches a `req.finally(...)` that nothing catches, so every
 * failed GET rejects there too. Toasting them again would show the hidden
 * ones and double the shown ones.
 *
 * @param {unknown} reason
 * @returns {boolean}
 */
export function shouldReportUnhandledRejection(reason) {
    if (reason === null || typeof reason !== 'object') {
        return true;
    }
    const { alreadyToasted, status, endpoint } = /** @type {any} */ (reason);
    if (alreadyToasted) {
        return false;
    }
    const isRequestError = reason instanceof Error && typeof status === 'number' && endpoint !== undefined;
    return !isRequestError;
}
