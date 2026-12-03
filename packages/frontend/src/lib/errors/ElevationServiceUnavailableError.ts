export class ElevationServiceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ElevationServiceUnavailableError';
  }
}
