import './globals.css';

export const metadata = {
  title: 'AI SDK chat on Twigg, no database',
  description: "The AI SDK's persistence example, with Twigg in place of the database.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
