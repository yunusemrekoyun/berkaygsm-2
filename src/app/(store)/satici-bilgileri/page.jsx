import { Suspense } from "react";
import SellerInfoPage from "../../../screens/legal/SellerInfoPage.jsx";

export const metadata = { title: "Satıcı Bilgileri" };

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SellerInfoPage />
    </Suspense>
  );
}
