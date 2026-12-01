/**
 * Where only the club adds customers, a person who types an address the club does not know is told so, because there is
 * nothing else they can do. This does tell a stranger whether an address is registered; the sign-in rate limit slows that
 * down. Where customers may sign up by themselves, the answer stays the same for every address.
 */
export const NOT_REGISTERED = 'This email is not registered. Please ask the club to add you.';
export const NO_PASSWORD_YET = 'You have no password yet. Use “First time here?” to set one.';
export const emailProblem = (code: string, message: string) => ({ message, problems: [{ code, field: 'identifier', message }] });
