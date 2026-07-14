import createNextIntlPlugin from "next-intl/plugin";

// Cookie-based locale, no i18n URL routing — see i18n/request.js.
const withNextIntl = createNextIntlPlugin("./i18n/request.js");

/** @type {import('next').NextConfig} */
const nextConfig = {};

export default withNextIntl(nextConfig);
