/** The page footer from the design. */
export function SiteFooter() {
  return (
    <footer className="t-footer">
      <div className="t-footer-in">
      <span className="t-footer-base">
        <img className="light-only" src="/assets/base-square-blue.png" alt="" width={12} height={12} />
        <img className="dark-only" src="/assets/base-square-white.png" alt="" width={12} height={12} />
        Built on Base
      </span>
      <span>Tutela</span>
      </div>
    </footer>
  );
}
