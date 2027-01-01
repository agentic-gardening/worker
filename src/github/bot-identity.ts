/** The account the worker acts as. */
export class BotIdentity {
  readonly login: string;
  /** address GitHub links to the account, for commits and sign-off */
  readonly email: string;

  constructor(login: string, id: number) {
    this.login = login;
    this.email = `${id}+${login}@users.noreply.github.com`;
  }

  is(login: string | null | undefined): boolean {
    return login?.toLowerCase() === this.login.toLowerCase();
  }
}
