import { Component, type ReactNode } from 'react'

// A part of a page that draws fallback for good once its drawn throws
export abstract class Boundary<Props> extends Component<Props, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  protected abstract drawn(): ReactNode
  protected abstract fallback(): ReactNode

  override render() {
    return this.state.failed ? this.fallback() : this.drawn()
  }
}
