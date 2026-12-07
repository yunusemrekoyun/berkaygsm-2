import { describe, expect, it, vi } from "vitest";

const sendEmail = vi.fn().mockResolvedValue({ ok: true });
vi.mock("../emailService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendEmail,
}));

const {
  buildPasswordResetEmail,
  buildPasswordResetUrl,
  sendPasswordResetEmail,
} = await import("./passwordReset.js");

describe("password reset mail", () => {
  it("builds a Turkish CepLife mail with the escaped reset link", () => {
    const resetUrl = "https://www.ceplife.com/reset-password?token=abc&x=<y>";
    const mail = buildPasswordResetEmail({
      user: { firstName: "Ayla <b>" },
      resetUrl,
      validMinutes: 30,
    });
    expect(mail.subject).toBe("CepLife şifre sıfırlama bağlantınız");
    expect(mail.html).toContain("Yeni şifre belirle");
    expect(mail.html).toContain("30 dakika");
    expect(mail.html).toContain("Ayla &lt;b&gt;");
    expect(mail.html).not.toContain("<y>");
    expect(mail.html).not.toMatch(/Berkay/i);
    expect(mail.text).toContain(resetUrl);
  });

  it("links to /reset-password on the public site", () => {
    expect(buildPasswordResetUrl("tok_en-1")).toMatch(/\/reset-password\?token=tok_en-1$/);
  });

  it("sends through the shared sendEmail", async () => {
    await sendPasswordResetEmail({
      user: { email: " Ayla@Example.com " },
      resetUrl: "https://x/reset-password?token=t",
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "ayla@example.com", subject: expect.any(String) })
    );
  });
});
