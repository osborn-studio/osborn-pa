import createNextIntlPlugin from "next-intl/plugin";

// Cookie-based locale, no i18n URL routing — see i18n/request.js.
const withNextIntl = createNextIntlPlugin("./i18n/request.js");

/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['@osborn/brain-reading-policy-candidate', '@osborn/brain-reading-policy', '@osborn/brain-reading-runtime'],
  outputFileTracingIncludes: {'/api/brain-policy-control': ['../../node_modules/@osborn/brain-reading-runtime/**/*','../../node_modules/@osborn/brain-reading-policy/**/*','../../node_modules/@osborn/brain-reading-policy-candidate/**/*'], '/api/brain-reading': ['./vendor/*.tgz', '../../node_modules/@osborn/brain-reading-policy/**/*', '../../node_modules/@osborn/brain-reading-policy-candidate/**/*']},
};

export default withNextIntl(nextConfig);
