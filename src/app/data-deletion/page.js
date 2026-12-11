import Link from "next/link";
import Image from "next/image";
import { ArrowLeft, Mail, ShieldCheck, Unlink, FileText, Clock, CheckCircle2, AlertCircle } from "lucide-react";

export const metadata = {
  title: "Data Deletion Instructions — Sellora",
  description:
    "How merchants, team members, and end-customers can request deletion of personal data processed by Sellora, verify ownership, and revoke connected channel access.",
  alternates: {
    canonical: "https://www.sellorachat.com/data-deletion",
  },
  openGraph: {
    title: "Data Deletion Instructions — Sellora",
    description:
      "Step-by-step instructions to request deletion of personal data processed by Sellora and disconnect connected sales channels.",
    url: "https://www.sellorachat.com/data-deletion",
    siteName: "Sellora",
    type: "website",
  },
};

const LAST_UPDATED = "April 2026";
const SUPPORT_EMAIL = "support@sellorachat.com";
const MAILTO_HREF = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Data Deletion Request — Sellora")}`;

const styles = {
  page: {
    background: "#09090B",
    color: "#F8FAFC",
    minHeight: "100vh",
    fontFamily: "var(--font-family, 'Plus Jakarta Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif)",
  },
  header: {
    borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
    background: "rgba(9, 9, 11, 0.88)",
    backdropFilter: "blur(12px)",
    position: "sticky",
    top: 0,
    zIndex: 100,
  },
  headerInner: {
    maxWidth: "960px",
    margin: "0 auto",
    padding: "0 24px",
    height: "68px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
  },
  brandLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "10px",
    color: "#F8FAFC",
    textDecoration: "none",
    fontWeight: 700,
    fontSize: "17px",
    letterSpacing: "-0.02em",
  },
  backLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    color: "#94A3B8",
    textDecoration: "none",
    fontSize: "14px",
    fontWeight: 500,
  },
  main: {
    maxWidth: "960px",
    margin: "0 auto",
    padding: "56px 24px 88px",
  },
  eyebrow: {
    display: "inline-block",
    fontSize: "12px",
    fontWeight: 600,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "#818CF8",
    marginBottom: "12px",
  },
  title: {
    fontSize: "clamp(1.85rem, 4vw, 2.5rem)",
    fontWeight: 800,
    letterSpacing: "-0.03em",
    lineHeight: 1.15,
    color: "#F8FAFC",
    margin: "0 0 14px",
  },
  lead: {
    fontSize: "16px",
    lineHeight: 1.65,
    color: "#CBD5E1",
    maxWidth: "700px",
    margin: "0 0 20px",
  },
  metaRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "16px 24px",
    fontSize: "13px",
    color: "#94A3B8",
    paddingBottom: "32px",
    borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
    marginBottom: "36px",
  },
  ctaBox: {
    background: "#111216",
    border: "1px solid rgba(99, 102, 241, 0.28)",
    borderRadius: "14px",
    padding: "24px",
    marginBottom: "36px",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
  },
  ctaButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    background: "#6366F1",
    color: "#FFFFFF",
    textDecoration: "none",
    fontSize: "14px",
    fontWeight: 600,
    padding: "11px 18px",
    borderRadius: "10px",
    whiteSpace: "nowrap",
  },
  article: {
    display: "flex",
    flexDirection: "column",
    gap: "28px",
  },
  section: {
    background: "#111216",
    border: "1px solid rgba(255, 255, 255, 0.07)",
    borderRadius: "14px",
    padding: "28px",
  },
  sectionHeader: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    marginBottom: "14px",
  },
  sectionIcon: {
    color: "#818CF8",
    flexShrink: 0,
  },
  h2: {
    fontSize: "19px",
    fontWeight: 700,
    letterSpacing: "-0.015em",
    color: "#F8FAFC",
    margin: 0,
  },
  h3: {
    fontSize: "15px",
    fontWeight: 600,
    color: "#E2E8F0",
    margin: "18px 0 8px",
  },
  p: {
    fontSize: "15px",
    lineHeight: 1.7,
    color: "#CBD5E1",
    margin: "0 0 12px",
  },
  pLast: {
    fontSize: "15px",
    lineHeight: 1.7,
    color: "#CBD5E1",
    margin: 0,
  },
  list: {
    margin: "8px 0 0",
    paddingLeft: "20px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    fontSize: "15px",
    lineHeight: 1.65,
    color: "#CBD5E1",
  },
  callout: {
    marginTop: "16px",
    padding: "14px 16px",
    background: "rgba(255, 255, 255, 0.03)",
    border: "1px solid rgba(255, 255, 255, 0.08)",
    borderRadius: "10px",
    fontSize: "14px",
    lineHeight: 1.6,
    color: "#CBD5E1",
  },
  inlineLink: {
    color: "#818CF8",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
  },
  code: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize: "13px",
    background: "rgba(255, 255, 255, 0.06)",
    border: "1px solid rgba(255, 255, 255, 0.09)",
    borderRadius: "6px",
    padding: "2px 6px",
    color: "#E2E8F0",
  },
  footer: {
    borderTop: "1px solid rgba(255, 255, 255, 0.08)",
    marginTop: "48px",
    paddingTop: "28px",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
    fontSize: "14px",
    color: "#94A3B8",
  },
  footerLinks: {
    display: "flex",
    flexWrap: "wrap",
    gap: "20px",
  },
  footerLink: {
    color: "#CBD5E1",
    textDecoration: "none",
    fontWeight: 500,
  },
};

export default function DataDeletionPage() {
  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <div style={styles.headerInner}>
          <Link href="/" style={styles.brandLink}>
            <Image
              src="/logo.png"
              alt="Sellora"
              width={30}
              height={30}
              style={{ width: 30, height: 30, borderRadius: 8 }}
            />
            <span>Sellora</span>
          </Link>
          <nav aria-label="Legal navigation" style={{ display: "flex", alignItems: "center", gap: "20px" }}>
            <Link href="/privacy" style={styles.backLink}>
              Privacy Policy
            </Link>
            <Link href="/" style={styles.backLink}>
              <ArrowLeft size={15} /> Back to Home
            </Link>
          </nav>
        </div>
      </header>

      <main style={styles.main}>
        <span style={styles.eyebrow}>Privacy &amp; Data Rights</span>
        <h1 style={styles.title}>Data Deletion Instructions</h1>
        <p style={styles.lead}>
          This page explains how merchants, team members, and individuals whose personal data is processed
          through Sellora (<span style={{ color: "#F8FAFC" }}>sellorachat.com</span>) can request deletion
          of their data or revoke connected social channel access.
        </p>

        <div style={styles.metaRow}>
          <span>Last updated: {LAST_UPDATED}</span>
          <span>
            Contact:{" "}
            <a href={MAILTO_HREF} style={styles.inlineLink}>
              {SUPPORT_EMAIL}
            </a>
          </span>
          <span>
            Related:{" "}
            <Link href="/privacy" style={styles.inlineLink}>
              Privacy Policy
            </Link>
          </span>
        </div>

        <div style={styles.ctaBox}>
          <div style={{ maxWidth: "560px" }}>
            <div style={{ fontSize: "16px", fontWeight: 700, color: "#F8FAFC", marginBottom: "4px" }}>
              Submit a Data Deletion Request
            </div>
            <div style={{ fontSize: "14px", color: "#94A3B8", lineHeight: 1.55 }}>
              Email <strong style={{ color: "#E2E8F0" }}>{SUPPORT_EMAIL}</strong> with the subject line{" "}
              <span style={styles.code}>Data Deletion Request — Sellora</span> and the identifying details
              listed below.
            </div>
          </div>
          <a href={MAILTO_HREF} style={styles.ctaButton}>
            <Mail size={16} />
            Email {SUPPORT_EMAIL}
          </a>
        </div>

        <article style={styles.article}>
          <section style={styles.section} aria-labelledby="who-can-request">
            <div style={styles.sectionHeader}>
              <ShieldCheck size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="who-can-request" style={styles.h2}>
                1. Who Can Request Data Deletion
              </h2>
            </div>
            <p style={styles.p}>
              You may submit a data deletion request if you fall into any of the following categories:
            </p>
            <ul style={styles.list}>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Merchants &amp; Account Owners:</strong> Business
                owners who registered a Sellora workspace and want to delete their account, workspace, or
                associated store records.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Team Members:</strong> Staff or collaborators invited
                to a Sellora workspace who want their user profile or access removed.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>End-Customers &amp; Channel Users:</strong> Individuals
                whose messages, contact details, or order information were processed through a merchant&apos;s
                connected sales channels (including WhatsApp, Instagram, Facebook Messenger, Telegram, or
                Email).
              </li>
            </ul>
            <div style={styles.callout}>
              <strong style={{ color: "#F8FAFC" }}>Note for end-customers:</strong> When you message a
              business using Sellora, that merchant controls the business relationship and customer records
              inside their workspace. When you contact us directly, we will verify your request and, where
              applicable, coordinate with the relevant merchant to process deletion of your personal data.
            </div>
          </section>

          <section style={styles.section} aria-labelledby="how-to-submit">
            <div style={styles.sectionHeader}>
              <Mail size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="how-to-submit" style={styles.h2}>
                2. How to Submit a Request &amp; What Information to Provide
              </h2>
            </div>
            <p style={styles.p}>
              To request deletion, send an email to{" "}
              <a href={MAILTO_HREF} style={styles.inlineLink}>
                {SUPPORT_EMAIL}
              </a>{" "}
              with the subject line <span style={styles.code}>Data Deletion Request — Sellora</span>.
              Please include enough detail for us to locate the relevant records accurately:
            </p>

            <h3 style={styles.h3}>If you are a Merchant, Account Owner, or Team Member</h3>
            <ul style={styles.list}>
              <li>The email address registered to your Sellora account (ideally send the request from this address).</li>
              <li>Your workspace or business name.</li>
              <li>
                Whether you are requesting full account and workspace deletion, removal of your individual
                team-member profile, or deletion of specific connected channel data.
              </li>
              <li>Any connected channels (e.g., Facebook Page name, Instagram handle, WhatsApp Business number, or Shopify store domain) associated with the workspace.</li>
            </ul>

            <h3 style={styles.h3}>If you are an End-Customer who messaged a Sellora Merchant</h3>
            <ul style={styles.list}>
              <li>Your full name (or the display name used in the conversation).</li>
              <li>The name of the merchant or store you interacted with.</li>
              <li>
                The channel used (WhatsApp, Instagram, Facebook Messenger, Telegram, or Email) and the
                relevant identifier — such as your phone number, Instagram/Telegram username, email address,
                or platform-scoped user ID.
              </li>
            </ul>
          </section>

          <section style={styles.section} aria-labelledby="verification">
            <div style={styles.sectionHeader}>
              <CheckCircle2 size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="verification" style={styles.h2}>
                3. Identity &amp; Account Ownership Verification
              </h2>
            </div>
            <p style={styles.p}>
              To protect merchant businesses and prevent unauthorized destruction of data, we verify every
              request before taking action:
            </p>
            <ul style={styles.list}>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Workspace &amp; Account Deletion:</strong> Requests to
                delete a merchant workspace must be confirmed by the registered account owner (for example,
                via confirmation from the verified owner email address or authorized account credentials).
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Team Member Requests:</strong> We confirm that the
                request originates from the team member&apos;s registered email address or an authorized
                workspace owner.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>End-Customer Requests:</strong> We may ask for
                reasonable confirmation that you control the phone number, email address, or social account
                referenced in the request before locating or deleting records.
              </li>
            </ul>
          </section>

          <section style={styles.section} aria-labelledby="what-is-deleted">
            <div style={styles.sectionHeader}>
              <FileText size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="what-is-deleted" style={styles.h2}>
                4. Data That May Be Deleted
              </h2>
            </div>
            <p style={styles.p}>
              Once your request is verified, and where legally permissible, Sellora will delete the
              applicable records from active operational systems, which may include:
            </p>
            <ul style={styles.list}>
              <li>Merchant account profile details, workspace settings, and team member associations.</li>
              <li>Connected channel integrations, webhook configurations, and stored API/OAuth access tokens.</li>
              <li>Conversation threads, incoming and outgoing message logs, and internal notes stored in Sellora.</li>
              <li>Customer CRM profiles, contact details, tags, and interaction records.</li>
              <li>Product catalogs, inventory entries, and order records stored within the Sellora workspace.</li>
              <li>AI agent configurations, uploaded knowledge base entries, campaigns, and automation rules.</li>
            </ul>
            <p style={{ ...styles.pLast, marginTop: "12px", fontSize: "14px", color: "#94A3B8" }}>
              Please note that deleting data from Sellora does not delete messages or records held
              independently on third-party platforms (such as Meta/Facebook, Instagram, WhatsApp, Telegram,
              or Shopify), which remain subject to those platforms&apos; own privacy policies and controls.
            </p>
          </section>

          <section style={styles.section} aria-labelledby="retained-data">
            <div style={styles.sectionHeader}>
              <AlertCircle size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="retained-data" style={styles.h2}>
                5. Information Retained for Legal or Operational Obligations
              </h2>
            </div>
            <p style={styles.p}>
              Even after a deletion request is fulfilled, certain limited records may be retained where
              necessary for legitimate legal, regulatory, financial, or security obligations, including:
            </p>
            <ul style={styles.list}>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Billing &amp; Payment Records:</strong> Subscription
                invoices, payment requests, and transaction references required for accounting, tax, or
                dispute-resolution purposes.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Security &amp; Audit Logs:</strong> Append-only system
                and security audit records retained to prevent fraud, investigate abuse, and maintain
                platform integrity.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Legal Compliance:</strong> Records we are legally
                required to preserve under applicable law or valid legal process.
              </li>
            </ul>
          </section>

          <section style={styles.section} aria-labelledby="timeline-and-backups">
            <div style={styles.sectionHeader}>
              <Clock size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="timeline-and-backups" style={styles.h2}>
                6. Processing Timeline &amp; Backup Retention
              </h2>
            </div>
            <p style={styles.p}>
              Data deletion requests are currently reviewed and executed manually by the Sellora team after
              identity and ownership verification is completed.
            </p>
            <ul style={styles.list}>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Request Review &amp; Active Deletion:</strong> Once we
                receive your email at{" "}
                <a href={MAILTO_HREF} style={styles.inlineLink}>
                  {SUPPORT_EMAIL}
                </a>
                , our team will confirm receipt, complete any required ownership verification, and process
                the deletion of verified records from our active database within a reasonable timeframe. We
                will send you a confirmation email once processing is complete.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Infrastructure Backups:</strong> Sellora&apos;s
                database infrastructure maintains automated backups managed by our cloud database provider
                for disaster recovery. Individual records are not manually edited out of historical
                snapshots; instead, deleted data remains inaccessible in the live application and is
                overwritten or expired automatically as backup snapshots age out under the hosting
                provider&apos;s standard retention schedule.
              </li>
            </ul>
          </section>

          <section style={styles.section} aria-labelledby="disconnect-integrations">
            <div style={styles.sectionHeader}>
              <Unlink size={19} style={styles.sectionIcon} aria-hidden="true" />
              <h2 id="disconnect-integrations" style={styles.h2}>
                7. Disconnecting Integrations &amp; Revoking Access
              </h2>
            </div>
            <p style={styles.p}>
              You do not need to wait for a manual deletion request to stop Sellora from receiving new data
              from your connected platforms:
            </p>
            <ul style={styles.list}>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Inside Sellora:</strong> Sign in to your Sellora
                dashboard, open <strong style={{ color: "#E2E8F0" }}>Settings → Integrations</strong>, and
                disconnect any connected channel (WhatsApp, Instagram, Facebook Messenger, Telegram, or
                Shopify). Disconnecting stops further message synchronization and removes the active
                channel connection.
              </li>
              <li>
                <strong style={{ color: "#F8FAFC" }}>Via Meta (Facebook &amp; Instagram):</strong> You can
                also revoke Sellora&apos;s permissions directly in your Facebook account under{" "}
                <strong style={{ color: "#E2E8F0" }}>
                  Settings &amp; Privacy → Settings → Business Integrations
                </strong>{" "}
                by selecting Sellora and choosing to remove it.
              </li>
            </ul>
            <p style={{ ...styles.pLast, marginTop: "12px", fontSize: "14px", color: "#94A3B8" }}>
              Disconnecting an integration revokes ongoing access immediately, while removing previously
              stored workspace history requires submitting a deletion request to{" "}
              <a href={MAILTO_HREF} style={styles.inlineLink}>
                {SUPPORT_EMAIL}
              </a>
              .
            </p>
          </section>
        </article>

        <footer style={styles.footer}>
          <span>© {new Date().getFullYear()} Sellora. All rights reserved.</span>
          <div style={styles.footerLinks}>
            <Link href="/privacy" style={styles.footerLink}>
              Privacy Policy
            </Link>
            <Link href="/terms" style={styles.footerLink}>
              Terms of Service
            </Link>
            <Link href="/" style={styles.footerLink}>
              Home
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
