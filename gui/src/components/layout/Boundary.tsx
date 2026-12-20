import { Component } from "preact";
import type { ComponentChildren } from "preact";

interface Props { name: string; children: ComponentChildren }
interface State { failed: boolean }

/** Barrière d'erreur d'une vue : une vue qui lève est remplacée par un message, le reste de l'application continue. */
export class Boundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State { return { failed: true }; }

  componentDidCatch(error: unknown): void { console.error(`Vue ${this.props.name} en panne`, error); }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div class="boundary" role="alert">
        <div class="grow">
          <div>La vue {this.props.name} n’a pas pu s’afficher</div>
          <div class="sub">Le reste de l’application fonctionne. Le détail de l’erreur est dans la console de développement.</div>
        </div>
        <button class="btn" onClick={() => this.setState({ failed: false })}>Recharger la vue</button>
      </div>
    );
  }
}
