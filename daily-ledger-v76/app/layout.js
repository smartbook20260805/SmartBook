export const metadata = {
  title: "日常帳本",
  description: "繁體中文收支與代墊費用管理"
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
