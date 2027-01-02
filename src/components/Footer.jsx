import { CONTRACTS } from '../config/contracts';

export default function Footer() {
  return (
    <footer className="page-footer">
      <div>
        lolbunny.fun &bull; Contract:{' '}
        <span className="mono">{CONTRACTS.PANCAKE_BUNNIES}</span> &bull; Powered
        by static SQLite + sql.js
      </div>
      <div style={{ marginTop: 4, opacity: 0.75 }}>
        Build <span className="mono">{__COMMIT_HASH__}</span> &bull;{' '}
        {__BUILD_TIME__}
      </div>
    </footer>
  );
}
