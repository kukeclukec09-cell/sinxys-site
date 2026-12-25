import React from 'react';

const SHOP_URL = 'https://payhip.com/sinxyaesshop';

function BagIcon() {
  return (
    <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 8h14l-1 12H6L5 8Z" />
      <path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </svg>
  );
}

export default function Shop() {
  return (
    <div className="console console--shop">
      <div className="console__inner">
        <div className="console__bar" aria-hidden="true">
          <div className="console__dots">
            <span />
            <span />
            <span />
          </div>
          <p className="console__path">sinxy://shop</p>
          <p className="console__id">TOOL_03 / PAYHIP</p>
        </div>

        <div className="console__body shop">
          <div className="shop__hero">
            <div className="shop__icon" aria-hidden="true">
              <BagIcon />
            </div>
            <div>
              <p className="shop__kicker">The AE shop</p>
              <h3 className="shop__title">Grab presets, projects and more from sinxy.</h3>
              <p className="shop__text">
                Everything is sold on Payhip, so checkout is safe and your files arrive right after you pay.
              </p>
            </div>
          </div>

          <div className="shop__perks">
            <div>
              <strong>Instant delivery</strong>
              <span>Download links land in your inbox the moment you buy.</span>
            </div>
            <div>
              <strong>Secure checkout</strong>
              <span>Payments are handled by Payhip. This site never sees your card.</span>
            </div>
            <div>
              <strong>Pairs with Convert</strong>
              <span>Got a file from a newer After Effects? Use the Convert tab to relabel it.</span>
            </div>
          </div>

          <div className="shop__actions">
            <a className="cta cta--link" href={SHOP_URL} target="_blank" rel="noopener noreferrer" data-sfx="success">
              Open the shop
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 17 17 7M9 7h8v8" />
              </svg>
            </a>
            <p className="convert__fine">Opens payhip.com/sinxyaesshop in a new tab.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
