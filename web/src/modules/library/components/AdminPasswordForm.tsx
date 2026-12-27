import { Alert, Button, Flex, Form, Input } from "antd";
import { useState } from "react";

import { LoadingStageNote } from "~/shared/components/LoadingStageNote";

type AdminPasswordFormProps = {
  signingIn: boolean;
  error: string | null;
  onSignIn: (adminPassword: string) => Promise<void>;
};

export function AdminPasswordForm({ signingIn, error, onSignIn }: AdminPasswordFormProps) {
  const [password, setPassword] = useState("");

  const submit = () => {
    setPassword("");
    void onSignIn(password);
  };

  return (
    <Form layout="vertical" onFinish={submit} data-testid="admin-password-form">
      <Flex vertical gap="small">
        <Form.Item label="Admin password" style={{ marginBottom: 0 }}>
          <Input.Password
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Nhập BEKO_ADMIN_PASSWORD của instance"
            autoComplete="current-password"
            data-testid="library-admin-password-input"
          />
        </Form.Item>
        {error && <Alert type="error" showIcon title={error} data-testid="admin-password-error" />}
        {signingIn && <LoadingStageNote stage="adminSignIn" />}
        <Flex>
          <Button
            type="primary"
            htmlType="submit"
            disabled={password.length === 0 || signingIn}
            data-testid="library-admin-submit-btn"
          >
            Mở Library
          </Button>
        </Flex>
      </Flex>
    </Form>
  );
}
