export type MailTemplate =
  | { name: "password_reset"; firstName: string; link: string; minutes: number }
  | { name: "notification"; firstName: string; title: string; body: string; link: string | null };

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
  /** The message holds a secret, such as a reset link, so the record keeps no copy of the text. */
  secret: boolean;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Strips line breaks so a name or title cannot add a header or split a subject line. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
}

function layout(heading: string, paragraphs: string[], action: { label: string; href: string } | null, after: string[] = []): string {
  const paragraph = (text: string) => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(text)}</p>`;
  const body = paragraphs.map(paragraph).join("");
  const closing = after.map(paragraph).join("");
  const button = action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(action.href)}" style="background:#0b5cad;color:#ffffff;padding:10px 18px;text-decoration:none;display:inline-block">${escapeHtml(action.label)}</a></p>` +
      `<p style="margin:0 0 16px;font-size:13px;color:#555555">If the button does not work, copy this address into your browser:<br>${escapeHtml(action.href)}</p>`
    : "";
  return (
    `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1c1f24">` +
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;padding:24px;border:1px solid #dcdfe4">` +
    `<p style="margin:0 0 20px;font-size:13px;font-weight:bold;letter-spacing:0.02em">Solektra OS</p>` +
    `<h1 style="margin:0 0 16px;font-size:18px">${escapeHtml(heading)}</h1>${body}${button}${closing}` +
    `<p style="margin:24px 0 0;font-size:12px;color:#777777">Solektra Rwanda</p></div></body></html>`
  );
}

export function renderMail(template: MailTemplate): RenderedMail {
  if (template.name === "password_reset") {
    const name = oneLine(template.firstName);
    const lines = [
      `Hello ${name},`,
      `Someone asked to reset the password for your Solektra OS account. Use the link below to choose a new password. It works once and expires in ${template.minutes} minutes.`,
    ];
    const ignore = "If you did not ask for this, you can ignore this message. Your password stays the same.";
    return {
      subject: "Reset your Solektra OS password",
      text: `${lines.join("\n\n")}\n\n${template.link}\n\n${ignore}\n`,
      html: layout("Reset your password", lines, { label: "Choose a new password", href: template.link }, [ignore]),
      secret: true,
    };
  }
  const name = oneLine(template.firstName);
  const title = oneLine(template.title);
  const intro = `Hello ${name},`;
  return {
    subject: title,
    text: `${intro}\n\n${title}\n${template.body}\n${template.link ? `\nOpen it: ${template.link}\n` : ""}\nYou can turn these emails off in Notification preferences.\n`,
    html: layout(title, [intro, template.body], template.link ? { label: "Open in Solektra OS", href: template.link } : null, ["You can turn these emails off in Notification preferences."]),
    secret: false,
  };
}
