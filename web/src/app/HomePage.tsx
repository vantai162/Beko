import { Badge, Button, Card, Flex, Layout, Typography } from "antd";

import { ServiceStatusCard } from "~/modules/status/components/ServiceStatusCard";
import { syncColors } from "~/shared/theme/tokens";

export function HomePage() {
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Content>
        <Flex
          vertical
          justify="center"
          gap="large"
          style={{ maxWidth: 560, minHeight: "100vh", margin: "0 auto", padding: 24 }}
        >
          <Typography.Text strong type="secondary">
            BEKO
          </Typography.Text>
          <Typography.Title style={{ margin: 0 }}>Watch Party độ trễ thấp</Typography.Title>
          <Typography.Text type="secondary">Mọi người thấy cùng một khung hình cùng lúc.</Typography.Text>
          <Card size="small">
            <Flex gap="middle">
              <Badge color={syncColors.ok} text="đồng bộ" />
              <Badge color={syncColors.adjusting} text="đang chỉnh" />
              <Badge color={syncColors.off} text="lệch" />
            </Flex>
          </Card>
          <ServiceStatusCard />
          <Button type="primary" size="large" style={{ alignSelf: "flex-start" }}>
            Tạo phòng
          </Button>
        </Flex>
      </Layout.Content>
    </Layout>
  );
}
