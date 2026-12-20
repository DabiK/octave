export function NotFound({ onReturn }: { onReturn(): void }) {
  return (
    <main class="main">
      <div class="empty">
        <h1>Unknown address</h1>
        <button class="btn" onClick={onReturn}>Return to session</button>
      </div>
    </main>
  );
}
