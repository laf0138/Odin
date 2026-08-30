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

export const metadata: Metadata = {
  metadataBase: new URL('https://odin-ballistics-lab.lanefishburn.chatgpt.site'),
  title: 'ODIN Ballistics Lab',
  description: 'A transparent, offline-first exterior ballistics workspace.',
  manifest: '/manifest.webmanifest',
  applicationName: 'ODIN Ballistics Lab',
  appleWebApp: { capable: true, title: 'ODIN', statusBarStyle: 'black-translucent' },
  icons: {
    icon: [{ url: '/icon-32.png', sizes: '32x32', type: 'image/png' }, { url: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'ODIN Ballistics Lab',
    description: 'Precision, made transparent.',
    images: [{ url: '/og.png', width: 1730, height: 909, alt: 'ODIN Ballistics Lab — Precision, made transparent.' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ODIN Ballistics Lab',
    description: 'Precision, made transparent.',
    images: ['/og.png'],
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
