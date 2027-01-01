/** The job doesn't fit in a repository variable any more. */
export class StateTooLarge extends Error {
  constructor() {
    super('the job does not fit in a repository variable');
    this.name = 'StateTooLarge';
  }
}
