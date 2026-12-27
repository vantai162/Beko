using System.Globalization;
using Beko.Server.Contracts;

namespace Beko.Server.Controllers;

// Phần chung của mọi yêu cầu có admin password: đếm lần sai theo địa chỉ gọi và báo bao lâu nữa được thử lại.
internal static class AdminRequests
{
    public static string CallerKey(HttpContext context)
    {
        var ip = context.Connection.RemoteIpAddress;
        return ip is null ? "local" : (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip).ToString();
    }

    public static void SetRetryAfter(HttpResponse response, int statusCode, ApiErrorResponse? error)
    {
        if (statusCode == StatusCodes.Status429TooManyRequests && error?.RetryAfterMs is long retryMs)
        {
            var retrySeconds = Math.Max(1, (long)Math.Ceiling(retryMs / 1000.0));
            response.Headers.RetryAfter = retrySeconds.ToString(CultureInfo.InvariantCulture);
        }
    }
}
