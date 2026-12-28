import type { PowerSaveBlocker } from 'electron'

// Bound to the live job, not to the reader tab. Never override screen sleep
// or modify any of the user's persistent energy settings.
export class GenerationPower {
  private running = false
  private token?: number
  constructor(private readonly system: Pick<PowerSaveBlocker, 'start' | 'stop'>) {}
  update(active: boolean) {
    if (this.running === active) return
    this.running = active
    try {
      if (active) this.token = this.system.start('prevent-app-suspension')
      else if (this.token !== undefined) {
        const id = this.token
        this.token = undefined
        this.system.stop(id)
      }
    } catch {
      // A denied power hint cannot block a checkpoint, shutdown or cancellation.
    }
  }
}
