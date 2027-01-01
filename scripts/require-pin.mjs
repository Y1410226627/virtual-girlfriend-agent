// 在绑定局域网地址之前检查。启动脚本通过进程环境传递口令。
if (!process.env.ACCESS_PIN?.trim() || process.env.ACCESS_PIN.length > 128) {
  console.error('局域网模式需要有效的 ACCESS_PIN，请双击「启动.cmd」或改用 npm start 仅在本机运行。');
  process.exitCode = 1;
}
