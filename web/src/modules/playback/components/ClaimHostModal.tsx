import { Alert, Button, Checkbox, Flex, Form, Input, Modal, Space, Typography } from "antd";
import { useState } from "react";

import { clearRememberedAdminSession, loadRememberedAdminSession } from "~/lib/adminAuth";
import type { ClaimHostRequest, ClaimHostResponse } from "~/lib/contracts";

type ClaimHostModalProps = {
  open: boolean;
  onCancel: () => void;
  onClaimHost: (request: ClaimHostRequest) => Promise<ClaimHostResponse>;
};

// Người có admin password (hoặc token admin đã nhớ trên trình duyệt) luôn lấy lại được quyền Host (sync-policy.md mục 17).
export function ClaimHostModal({ open, onCancel, onClaimHost }: ClaimHostModalProps) {
  const [adminPassword, setAdminPassword] = useState("");
  const [rememberAdmin, setRememberAdmin] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedSession, setSavedSession] = useState(() => loadRememberedAdminSession(Date.now()));

  const refreshSavedSession = () => setSavedSession(loadRememberedAdminSession(Date.now()));

  const submitClaim = async (useSavedToken: boolean) => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const response = await onClaimHost({
        adminPassword: useSavedToken ? null : adminPassword,
        adminToken: useSavedToken && savedSession ? savedSession.token : null,
        rememberAdmin,
      });
      if (!response.succeeded) {
        if (response.code === "invalid_admin_token") {
          clearRememberedAdminSession();
          refreshSavedSession();
        }
        const suffix =
          typeof response.remainingAttempts === "number" && response.remainingAttempts > 0
            ? ` (còn ${response.remainingAttempts} lần thử)`
            : "";
        setErrorMsg(`${response.message}${suffix}`);
        return;
      }

      setAdminPassword("");
      onCancel();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Không lấy lại được quyền Host.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Lấy lại quyền Host"
      onCancel={() => {
        setAdminPassword("");
        setErrorMsg(null);
        onCancel();
      }}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          Huỷ
        </Button>,
        savedSession ? (
          <Button
            key="token"
            type="default"
            loading={submitting}
            onClick={() => void submitClaim(true)}
            data-testid="claim-host-saved-token-btn"
          >
            Dùng quyền admin đã nhớ
          </Button>
        ) : null,
        <Button
          key="submit"
          type="primary"
          loading={submitting}
          disabled={adminPassword.length === 0}
          onClick={() => void submitClaim(false)}
          data-testid="claim-host-submit-btn"
        >
          Xác nhận lấy lại quyền Host
        </Button>,
      ]}
    >
      <Flex vertical gap="middle">
        <Typography.Text type="secondary">
          Chủ instance có admin password luôn lấy lại được quyền Host ở mọi thời điểm.
        </Typography.Text>

        {savedSession && (
          <Alert
            type="info"
            showIcon
            title="Trình duyệt đang nhớ quyền admin"
            description={
              <Space wrap>
                <Typography.Text type="secondary">
                  Bạn có thể bấm &ldquo;Dùng quyền admin đã nhớ&rdquo; ngay hoặc nhập lại admin password bên dưới.
                </Typography.Text>
                <Button
                  size="small"
                  onClick={() => {
                    clearRememberedAdminSession();
                    refreshSavedSession();
                  }}
                >
                  Quên quyền admin
                </Button>
              </Space>
            }
          />
        )}

        {errorMsg && <Alert type="error" showIcon title={errorMsg} data-testid="claim-host-error" />}

        <Form layout="vertical" onFinish={() => void submitClaim(false)}>
          <Form.Item label="Admin password" style={{ marginBottom: 8 }}>
            <Input.Password
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              placeholder="Nhập BEKO_ADMIN_PASSWORD"
              data-testid="claim-host-password-input"
            />
          </Form.Item>
          <Checkbox checked={rememberAdmin} onChange={(e) => setRememberAdmin(e.target.checked)}>
            Nhớ quyền admin trên trình duyệt này
          </Checkbox>
        </Form>
      </Flex>
    </Modal>
  );
}
