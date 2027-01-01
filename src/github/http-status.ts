/** The HTTP status of an Octokit error. */
export class HttpStatus {
  private readonly status: number | undefined;

  constructor(error: unknown) {
    this.status = (error as { status?: number } | undefined)?.status;
  }

  isOneOf(...statuses: number[]): boolean {
    return this.status !== undefined && statuses.includes(this.status);
  }
}
