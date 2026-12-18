// Passwords are passed through unchanged; registration's non-empty rule remains in force.
export function validateAccountChange({ username, currentUsername, currentPassword, newPassword, confirmPassword }) {
  const fields = {}
  if (username && !/^[a-zA-Z0-9_-]{3,40}$/.test(username)) fields.accountUsername = '账号需为 3–40 位字母、数字、下划线或短横线。'
  if (!currentPassword) fields.currentPassword = '请输入当前密码。'
  if (newPassword !== confirmPassword) fields.confirmPassword = '两次输入的新密码不一致。'
  if ((!username || username === currentUsername) && !newPassword) fields.accountChange = '请修改账号名或填写新密码。'
  return fields
}
