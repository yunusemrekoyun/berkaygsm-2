import { describe, expect, it, vi } from "vitest";

const sendEmail = vi.fn().mockResolvedValue({ ok: true });
vi.mock("../emailService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendEmail,
}));

const {
  buildEmailChangedEmail,
  maskEmailAddress,
  sendEmailChangedEmail,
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

  it("masks the new address in the e-mail change notice", () => {
    expect(maskEmailAddress("Yeni.Adres@Example.com")).toBe("y***@example.com");
    expect(maskEmailAddress("bad")).toBe("");
    const mail = buildEmailChangedEmail({
      user: { firstName: "Ayla" },
      newEmail: "yeni.adres@example.com",
    });
    expect(mail.subject).toBe("CepLife hesabınızın e-posta adresi değiştirildi");
    expect(mail.html).toContain("y***@example.com");
    expect(mail.html).not.toContain("yeni.adres@example.com");
    expect(mail.text).not.toContain("yeni.adres@example.com");
  });

  it("sends the e-mail change notice to the previous address", async () => {
    sendEmail.mockClear();
    await sendEmailChangedEmail({
      user: { email: "yeni@example.com" },
      previousEmail: " Eski@Example.com ",
      newEmail: "yeni@example.com",
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "eski@example.com" })
    );
  });
});
