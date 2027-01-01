// Dire ce qui a échoué sans jamais recopier une valeur privée.
import { AgentRunError } from "../agent-run.ts";

/** L'outil a répondu par une erreur, ou trop tard. La connexion reste bonne. */
export class ToolFailure extends AgentRunError {}
/** La fonction n'est plus celle que la personne a acceptée. */
export class ReviewRequired extends AgentRunError {}
/** Le serveur demande un compte. */
export class SignInRequired extends AgentRunError {}
/** Le serveur refuse la clé donnée avec ce plugin : elle sera redemandée. */
export class KeyRefused extends AgentRunError {}
/** Le transport est tombé. `sent` : l'action a pu être exécutée, ne jamais la rejouer. */
export class ConnectionLost extends Error { readonly sent: boolean; constructor(sent: boolean) { super("Connection lost."); this.sent = sent; } }
/** Le service refuse l'inscription d'une application : il reste une clé. */
export class KeyRequired extends SignInRequired {}
