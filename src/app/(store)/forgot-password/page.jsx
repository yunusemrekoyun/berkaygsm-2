import { Suspense } from "react";
import ForgotPasswordPage from "../../../screens/ForgotPasswordPage.jsx";

export const metadata = {
  title: "Şifremi Unuttum",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ForgotPasswordPage />
    </Suspense>
  );
}
