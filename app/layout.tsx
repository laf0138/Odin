import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

export const metadata: Metadata = {
  metadataBase: new URL('https://odin-ballistics-lab.lanefishburn.chatgpt.site'),
  title: 'ODIN Ballistics Lab',
  description: 'A transparent, offline-first exterior ballistics workspace.',
  manifest: `${BASE}/manifest.webmanifest`,
  applicationName: 'ODIN Ballistics Lab',
  appleWebApp: { capable: true, title: 'ODIN', statusBarStyle: 'black-translucent' },
  icons: {
    icon: [{ url: `${BASE}/icon-32.png`, sizes: '32x32', type: 'image/png' }, { url: `${BASE}/icon-512.png`, sizes: '512x512', type: 'image/png' }],
    apple: [{ url: `${BASE}/apple-touch-icon.png`, sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'ODIN Ballistics Lab',
    description: 'Precision, made transparent.',
    images: [{ url: `${BASE}/og.png`, width: 1730, height: 909, alt: 'ODIN Ballistics Lab — Precision, made transparent.' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ODIN Ballistics Lab',
    description: 'Precision, made transparent.',
    images: [`${BASE}/og.png`],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
