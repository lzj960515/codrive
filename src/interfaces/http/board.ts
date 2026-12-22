/** 凭据仅随本机入口页返回，前端静态资源不包含用户数据。 */
export function renderBoardPage(accessToken: string): string {
  const token = accessToken.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="codrive-token" content="${token}">
  <title>Codrive · 产品工作台</title>
  <link rel="stylesheet" href="/assets/board.css">
  <script type="module" src="/assets/board.js"></script>
</head>
<body><div id="app"></div></body>
</html>`;
}
