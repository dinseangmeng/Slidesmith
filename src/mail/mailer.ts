import { config } from "../config.ts";
import { logLine } from "../ops/log.ts";

export type Mail = { to: string; subject: string; text: string; html?: string };

export const outbox: Mail[] = [];

export function mailConfigured(): boolean {
  return Boolean(config.mail.resendApiKey && config.mail.from);
}

export async function sendMail(mail: Mail): Promise<boolean> {
  if (!mailConfigured()) {
    outbox.push(mail);
    if (outbox.length > 50) outbox.shift();
    logLine("info", "mail not sent, no mail provider configured", { to: mail.to, subject: mail.subject, text: mail.text });
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.mail.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: config.mail.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
    });
    if (!res.ok) {
      logLine("error", "mail provider refused the message", { status: res.status, body: (await res.text()).slice(0, 300) });
      return false;
    }
    return true;
  } catch (e) {
    logLine("error", "mail could not be sent", { error: (e as Error).message });
    return false;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function actionMail(to: string, subject: string, intro: string, buttonText: string, url: string, outro: string): Mail {
  return {
    to,
    subject,
    text: `${intro}\n\n${url}\n\n${outro}`,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(buttonText)}</a></p><p style="color:#667">${escapeHtml(outro)}</p>`,
  };
}
