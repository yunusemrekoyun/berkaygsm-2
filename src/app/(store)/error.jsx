"use client";

import ErrorScreen from "../../components/errors/ErrorScreen.jsx";

// Shown inside the store layout (header and footer stay) when a page fails.
export default function StoreError({ error, reset }) {
  return <ErrorScreen error={error} reset={reset} />;
}
