import { Suspense } from "react";
import ResetPasswordPage from "../../../screens/ResetPasswordPage.jsx";

export const metadata = {
  title: "Yeni Şifre Belirle",
  robots: { index: false, follow: false },
  // The reset token is in the URL; never send it to other sites as a referrer.
  referrer: "no-referrer",
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordPage />
    </Suspense>
  );
}
