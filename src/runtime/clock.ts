import { injectable } from 'inversify';

@injectable()
export class Clock {
  now(): Date {
    return new Date();
  }

  async sleep(ms: number): Promise<void> {
    await new Promise<void>(resolve => setTimeout(resolve, ms));
  }
}
