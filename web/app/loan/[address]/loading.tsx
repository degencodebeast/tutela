// Shown while the page server reads the chain. On a fork a cold read can take up to 30 s, and without this the browser
// shows nothing until the page is ready. It has no timer: it stays until the page replaces it.
export default function Loading() {
  return (
    <div className="tutela">
      <main className="t-main">
        <section className="t-panel t-msg" role="status">
          <p>Reading the chain. This can take a few seconds.</p>
        </section>
      </main>
    </div>
  );
}
