import { Component } from "preact";
import type { ComponentChildren } from "preact";

interface Props { name: string; children: ComponentChildren }
interface State { failed: boolean }

/** Barrière d'erreur d'une vue : une vue qui lève est remplacée par un message, le reste de l'application continue. */
export class Boundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State { return { failed: true }; }

  componentDidCatch(error: unknown): void { console.error(`View ${this.props.name} unavailable`, error); }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div class="boundary" role="alert">
        <div class="grow">
          <div>The {this.props.name} view could not load</div>
          <div class="sub">The rest of the app is still available. See the developer console for details.</div>
        </div>
        <button class="btn" onClick={() => this.setState({ failed: false })}>Reload view</button>
      </div>
    );
  }
}
