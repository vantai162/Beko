// navigator.clipboard chỉ có trên HTTPS và localhost, mà Host hay mở Beko bằng http://<địa chỉ mạng>: khi đó dùng cách cũ.
export async function copyText(text: string): Promise<void> {
  if (window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) {
    throw new Error("copy_failed");
  }
}
