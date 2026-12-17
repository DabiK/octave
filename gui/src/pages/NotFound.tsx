export function NotFound({ onReturn }: { onReturn(): void }) {
  return (
    <main class="main">
      <div class="empty">
        <h1>Adresse inconnue</h1>
        <button class="btn" onClick={onReturn}>Revenir à la session</button>
      </div>
    </main>
  );
}
