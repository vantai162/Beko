import { Alert, Button, Card, Empty, Flex, Input, List, Space, Spin, Typography } from "antd";
import { useState } from "react";

import { useAnalyzeAddedFiles, useMediaAnalysis } from "~/modules/library/library.hooks";
import { MediaAnalysisSummary } from "~/modules/library/components/MediaAnalysisSummary";
import { PreEncodeCard } from "~/modules/library/components/PreEncodeCard";

// Library Media File: mỗi file một dòng kèm kết quả Media Analysis và cảnh báo chi phí hiện cạnh file
// (quality.md mục 13). Đường dẫn là đường dẫn trong thư mục media của instance (BEKO_MEDIA_ROOT).
export function LibraryPage() {
  const [input, setInput] = useState("");
  const [paths, setPaths] = useState<readonly string[]>([]);
  const { states, analyze } = useMediaAnalysis();
  useAnalyzeAddedFiles(paths, analyze);

  const addPath = () => {
    const path = input.trim();
    if (path.length > 0 && !paths.includes(path)) {
      setPaths((prev) => [...prev, path]);
      setInput("");
    }
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={4}>Library</Typography.Title>
      <Typography.Text type="secondary">
        Mỗi file mới được phân tích tự động; kết quả lưu lại nên file không đổi thì không phân tích lại.
      </Typography.Text>
      <Space.Compact style={{ width: "100%" }}>
        <Input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onPressEnter={addPath}
          placeholder="Đường dẫn file trong thư mục media, vd phim/ten-phim.mkv"
          aria-label="Đường dẫn Media File"
        />
        <Button type="primary" onClick={addPath} disabled={input.trim().length === 0}>
          Thêm vào library
        </Button>
      </Space.Compact>
      {paths.length === 0 ? (
        <Empty description="Chưa có Media File nào trong library." />
      ) : (
        <List
          dataSource={[...paths]}
          renderItem={(path) => {
            const state = states[path];
            return (
              <List.Item key={path}>
                <Card size="small" style={{ width: "100%" }} title={path}>
                  {!state || state.analyzing ? (
                    <Spin tip="Đang phân tích file…">
                      <div style={{ minHeight: 40 }} />
                    </Spin>
                  ) : state.error ? (
                    <Alert
                      type="error"
                      showIcon
                      title="Không phân tích được file"
                      description={state.error}
                      action={
                        <Button size="small" onClick={() => void analyze(path, true)}>
                          Thử lại, chạy idet
                        </Button>
                      }
                    />
                  ) : state.analysis ? (
                    <MediaAnalysisSummary analysis={state.analysis} fromCache={state.fromCache} />
                  ) : null}
                </Card>
              </List.Item>
            );
          }}
        />
      )}
      <PreEncodeCard path={paths.at(-1) ?? null} />
    </Flex>
  );
}
