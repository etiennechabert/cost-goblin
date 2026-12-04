/** An fs error carrying `code` (`EPERM`, `ENOSPC`, ...), for a mocked fs call
 *  to reject with. */
export const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: injected`), { code });
