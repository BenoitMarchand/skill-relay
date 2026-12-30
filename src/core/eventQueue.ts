/** Handles events in the order they came in, also when it isn't clear yet what some of them concern. */
export class EventQueue {
  private readonly waiting: (() => void)[] = [];
  private holds = 0;

  /** Lets what is added from now on wait until the function returned is called. */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      // Handling one may hold up the next ones again.
      while (this.holds === 0 && this.waiting.length > 0) this.waiting.shift()!();
    };
  }

  add(handle: () => void): void {
    if (this.holds > 0) this.waiting.push(handle);
    else handle();
  }
}
