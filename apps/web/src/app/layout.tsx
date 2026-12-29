import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import type { ReactNode } from 'react';
import { StoreProviders } from '@/components/providers/StoreProviders';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: {
    default: 'QuickCart — Hyperlocal Grocery Delivery',
    template: '%s · QuickCart',
  },
  description:
    'QuickCart responsive storefront, store administration, and delivery partner operations platform.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#075E46',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-dvh bg-[#F7FAF8] text-[#142B26] antialiased">
        <a href="#main-content" className="qc-skip-link">
          Skip to main content
        </a>
        <StoreProviders>{children}</StoreProviders>
      </body>
    </html>
  );
}
