import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useNetwork } from "../context/NetworkContext";
import { useUIStore } from "../store/uiStore";
import { NotificationBell } from "./NotificationBell";
import { LanguageSelector } from "./LanguageSelector";
import "./Navigation.css";

interface NavigationProps {
  currentPage: string;
  onPageChange: (page: string) => void;
  walletAddress: string | null;
  onDisconnect: () => void;
  wsConnected?: boolean;
}

export interface NavItem {
  id: string;
  labelKey: string;
  icon: string;
}

// Hoisted to module scope so items are created once and never duplicated on
// re-render (#1554). Main sections come first, followed by admin/settings.
export const NAV_ITEMS: readonly NavItem[] = [
  { id: "dashboard", labelKey: "dashboard", icon: "📊" },
  { id: "earnings-dashboard", labelKey: "earningsDashboard", icon: "💎" },
  { id: "earnings-history", labelKey: "earningsHistory", icon: "💹" },
  { id: "earnings", labelKey: "multiContractEarnings", icon: "💵" },
  { id: "onboarding", labelKey: "onboarding", icon: "🚀" },
  { id: "transactions", labelKey: "transactions", icon: "📋" },
  { id: "timeline", labelKey: "timeline", icon: "🕐" },
  { id: "forecast", labelKey: "forecast", icon: "📈" },
  { id: "tokenomics", labelKey: "tokenomics", icon: "🪙" },
  { id: "impact", labelKey: "impact", icon: "🌱" },
  { id: "disputes", labelKey: "disputes", icon: "⚖️" },
  { id: "tax-info", labelKey: "taxInfo", icon: "🧾" },
  { id: "payment-holds", labelKey: "paymentHolds", icon: "⏸️" },
  { id: "profile", labelKey: "userProfile", icon: "👤" },
  { id: "feed", labelKey: "activityFeed", icon: "📡" },
  { id: "forum", labelKey: "communityForum", icon: "💬" },
  { id: "admin", labelKey: "admin", icon: "👑" },
  { id: "feature-flags", labelKey: "featureFlags", icon: "🚩" },
  { id: "initialize", labelKey: "initialize", icon: "⚙️" },
  { id: "distribute", labelKey: "distribute", icon: "💰" },
  { id: "secondary", labelKey: "secondary", icon: "🔄" },
  { id: "health", labelKey: "health", icon: "🏥" },
  { id: "webhooks", labelKey: "webhooks", icon: "🔔" },
  { id: "bulk-import", labelKey: "bulkImport", icon: "📥" },
  { id: "settings", labelKey: "settings", icon: "⚡" },
];

export const Navigation: React.FC<NavigationProps> = ({
  currentPage,
  onPageChange,
  walletAddress,
  onDisconnect,
  wsConnected = false,
}) => {
  const { t } = useTranslation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const connectionLabel = wsConnected ? "WebSocket connected" : "WebSocket disconnected";
  const isDark = useUIStore((s) => s.isDark);
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const { network, setNetwork } = useNetwork();

  // Close mobile drawer on Escape and lock body scroll while open (#920).
  // The drawer overlays the page on small screens, so background content
  // must not scroll underneath it.
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setIsMobileMenuOpen(false);
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMobileMenuOpen]);

  // Issue #156 — update browser tab title whenever the active page changes
  useEffect(() => {
    const item = NAV_ITEMS.find((n) => n.id === currentPage);
    const label = item ? t(`navigation.${item.labelKey}`) : currentPage;
    document.title = `${label} - Stellar Royalty Splitter`;
  }, [currentPage, t]);

  function copyAddress() {
    if (!walletAddress) return;
    navigator.clipboard.writeText(walletAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const toggleMobileMenu = () => {
    setIsMobileMenuOpen(!isMobileMenuOpen);
  };

  const handleNavClick = (page: string) => {
    onPageChange(page);
    setIsMobileMenuOpen(false);
  };

  return (
    <nav className="navigation">
      <div className="nav-container">
        <div className="nav-brand">
          <div className="nav-logo">🌟</div>
          <h1>Stellar Splitter</h1>
        </div>

        <button
          className="mobile-menu-btn"
          onClick={toggleMobileMenu}
          aria-label="Toggle menu"
          aria-expanded={isMobileMenuOpen}
          aria-controls="mobile-nav-links"
        >
          {isMobileMenuOpen ? "✕" : "☰"}
        </button>

        {/* #920 — slide-in drawer: backdrop click closes, drawer slides in
            from the left on small screens (CSS media queries). On desktop
            widths this renders inline as before and the backdrop is hidden. */}
        {isMobileMenuOpen && (
          <div
            className="nav-drawer-backdrop"
            aria-hidden="true"
            onClick={() => setIsMobileMenuOpen(false)}
          />
        )}

         <ul
          id="mobile-nav-links"
          className={`nav-links ${isMobileMenuOpen ? "active" : ""}`}
          role="list"
        >
          {NAV_ITEMS.map((item) => (
            <li key={item.id}>
              <button
                className={`nav-link ${currentPage === item.id ? "active" : ""}`}
                onClick={() => handleNavClick(item.id)}
                aria-current={currentPage === item.id ? "page" : undefined}
              >
                <span className="nav-icon">{item.icon}</span>
                <span className="nav-label">{t(`navigation.${item.labelKey}`)}</span>
              </button>
            </li>
          ))}
        </ul>

        <div className="nav-wallet" title={connectionLabel}>
          <LanguageSelector compact />
          {/* Network toggle — issue #231 */}
          <button
            className={`network-toggle network-toggle--${network}`}
            onClick={() => setNetwork(network === "testnet" ? "mainnet" : "testnet")}
            aria-label={t("wallet.switchNetwork", { network: network === "testnet" ? t("wallet.mainnet") : t("wallet.testnet") })}
            title={t("wallet.switchNetwork", { network: network === "testnet" ? t("wallet.mainnet") : t("wallet.testnet") })}
          >
            <span className="network-dot" aria-hidden="true" />
            <span className="network-label">
              {network === "testnet" ? t("wallet.testnet") : t("wallet.mainnet")}
            </span>
          </button>

          {walletAddress && (
            <NotificationBell />
          )}

          <button
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label="Toggle theme"
          >
            {isDark ? "☀️" : "🌙"}
          </button>

          {/* Wallet status badge — issue #249 */}
          <div
            className={`wallet-status wallet-status--${walletAddress ? "connected" : "disconnected"}`}
            aria-label={walletAddress ? `${t("wallet.connected")}: ${walletAddress}` : t("wallet.disconnected")}
          >
            <span className="wallet-status-dot" aria-hidden="true" />
            {walletAddress ? (
              <>
                <span
                  className="wallet-status-address"
                  title={walletAddress}
                  onClick={copyAddress}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === "Enter" && copyAddress()}
                  aria-label={copied ? "Address copied" : "Click to copy wallet address"}
                >
                  {walletAddress.slice(0, 6)}...{walletAddress.slice(-4)}
                  {copied && <span className="wallet-copied-indicator"> ✓</span>}
                </span>
                <button
                  className="wallet-disconnect-btn"
                  onClick={onDisconnect}
                  aria-label="Disconnect wallet"
                  title="Disconnect wallet"
                >
                  ✕
                </button>
              </>
            ) : (
              <span className="wallet-status-label">{t("wallet.disconnected")}</span>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
};
