import { Clock } from '../src/runtime/clock';

/** Time moves only when the code sleeps or a test says so. */
export class FakeClock extends Clock {
  private time = Date.parse('2027-01-10T12:00:00Z');

  override now(): Date {
    return new Date(this.time);
  }

  override async sleep(ms: number): Promise<void> {
    this.time += ms;
  }

  /** GitHub's format, without milliseconds */
  stamp(): string {
    return this.now().toISOString().replace('.000Z', 'Z');
  }
}
