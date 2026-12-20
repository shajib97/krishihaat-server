import nodemailer from "nodemailer";

export function createEmailSender(emailConfig) {
  const smtp = emailConfig?.smtp;
  if (!smtp) return null;

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure,
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.password } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  return async (message) => {
    await transporter.sendMail({
      from: smtp.from,
      ...message,
    });
  };
}

function publicLink(url, origin, defaultCallback) {
  const source = new URL(url);
  const link = new URL(source.pathname + source.search, origin);
  if (defaultCallback && !link.searchParams.get("callbackURL")) {
    link.searchParams.set("callbackURL", defaultCallback);
  }
  return link.href;
}

export function createAuthEmailCallbacks(sendEmail, publicUrl) {
  return {
    async sendVerificationEmail({ user, url }) {
      await sendEmail({
        to: user.email,
        subject: "Confirm your KrishiHaat email",
        text: "Confirm your email address by opening this link within one hour:\n\n" +
          publicLink(url, publicUrl) +
          "\n\nIf you did not request this email, you can ignore it.",
      });
    },
    async sendResetPassword({ user, url }) {
      await sendEmail({
        to: user.email,
        subject: "Reset your KrishiHaat password",
        text: "Reset your password by opening this link within 30 minutes:\n\n" +
          publicLink(url, publicUrl, "/reset-password") +
          "\n\nIf you did not request a password reset, you can ignore this email.",
      });
    },
    async sendChangeEmailConfirmation({ user, url }) {
      await sendEmail({
        to: user.email,
        subject: "Confirm your KrishiHaat email change",
        text: "Confirm your request to change your email address by opening this link within one hour:\n\n" +
          publicLink(url, publicUrl) +
          "\n\nIf you did not request this change, you can ignore this email.",
      });
    },
  };
}
