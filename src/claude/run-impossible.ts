/** Starting this run again would fail the same way. */
export class RunImpossible extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunImpossible';
  }
}
