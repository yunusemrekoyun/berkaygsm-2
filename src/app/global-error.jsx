"use client";

import "./globals.css";
import ErrorScreen from "../components/errors/ErrorScreen.jsx";

// Replaces the root layout when even the layout fails, so it brings its own
// <html>/<body> and stylesheet.
export default function GlobalError({ error, reset }) {
  return (
    <html lang="tr">
      <head>
        <title>Bir Sorun Oluştu | CepLife</title>
        <meta name="robots" content="noindex" />
      </head>
      <body className="font-sans">
        <ErrorScreen error={error} reset={reset} fullScreen />
      </body>
    </html>
  );
}
