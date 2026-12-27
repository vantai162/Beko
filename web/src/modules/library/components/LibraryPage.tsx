import { Alert, Button, Card, Empty, Flex, Input, Layout, List, Typography } from "antd";
import { useState } from "react";
import { Link } from "react-router";

import { AdminPasswordForm } from "~/modules/library/components/AdminPasswordForm";
import { LibraryEntryCard } from "~/modules/library/components/LibraryEntryCard";
import { PreEncodeCard } from "~/modules/library/components/PreEncodeCard";
import { useAdminSession, useLibrary, usePreEncode } from "~/modules/library/library.hooks";
import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

// Library Media File: mỗi file trong thư mục media của instance một dòng, kèm Media Analysis và cảnh báo chi phí
// (quality.md mục 13).
export function LibraryPage() {
  const [filter, setFilter] = useState("");
  const { session, signingIn, signInError, signIn, expire } = useAdminSession();
  const adminToken = session?.token ?? null;
  const library = useLibrary(adminToken, expire);
  const preEncode = usePreEncode(adminToken);

  const wanted = filter.trim().toLowerCase();
  const shown = library.entries.filter((entry) => entry.name.toLowerCase().includes(wanted));
  const preEncodeLockedReason = preEncode.status?.allowPreEncode
    ? null
    : preEncode.status
      ? "Instance đã tắt tạo trước."
      : "Chưa đọc được trạng thái tạo trước.";

  return (
    <Layout.Content style={{ padding: 24, maxWidth: 960, margin: "0 auto", width: "100%" }}>
      <Flex vertical gap="middle">
        <Flex justify="space-between" align="center" wrap gap="small">
          <Typography.Title level={3} style={{ margin: 0 }}>
            Library
          </Typography.Title>
          <Link to="/">
            <Button>Về trang chủ</Button>
          </Link>
        </Flex>

        {session === null ? (
          <Card size="small" title="Cần admin password để xem file trên server">
            <AdminPasswordForm signingIn={signingIn} error={signInError} onSignIn={signIn} />
          </Card>
        ) : (
          <>
            <Flex gap="small">
              <Input
                allowClear
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Lọc theo tên file"
                aria-label="Lọc theo tên file"
              />
              <Button onClick={library.reload} disabled={library.loading} data-testid="library-reload-btn">
                Đọc lại thư mục
              </Button>
            </Flex>
            {library.loading && <LoadingStageNote stage="libraryListing" />}
            {library.loadError && <Alert type="error" showIcon title={library.loadError} />}
            {library.truncated && (
              <Alert
                type="warning"
                showIcon
                title={`Thư mục media có quá nhiều file: chỉ hiện ${library.entries.length} file.`}
                description="File không có ở đây vẫn dùng được: gõ đường dẫn của nó khi chọn Source."
              />
            )}
            {library.entries.length === 0 && !library.loading && !library.loadError ? (
              <Empty description="Thư mục media chưa có video nào. Chép file vào thư mục BEKO_MEDIA_DIR (mặc định ./media-files) rồi bấm Đọc lại thư mục." />
            ) : (
              <List
                dataSource={shown}
                rowKey="path"
                locale={{ emptyText: "Không có file nào khớp." }}
                pagination={shown.length > 20 ? { pageSize: 20 } : false}
                renderItem={(entry) => (
                  <List.Item>
                    <LibraryEntryCard
                      entry={entry}
                      analyzing={library.analyzingPath === entry.path}
                      error={library.errors[entry.path] ?? null}
                      preEncodeLockedReason={preEncodeLockedReason}
                      onRetry={() => library.retry(entry.path)}
                      onPreEncode={() => void preEncode.start("file", entry.path)}
                    />
                  </List.Item>
                )}
              />
            )}
            <PreEncodeCard
              status={preEncode.status}
              statusError={preEncode.statusError}
              loading={preEncode.loading}
              onStartLibrary={() => void preEncode.start("library", "")}
            />
          </>
        )}
      </Flex>
    </Layout.Content>
  );
}
