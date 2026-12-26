#:sdk Microsoft.NET.Sdk.Web
// Endpoint chuyển tiếp tối thiểu để đo chi phí proxy của coordinator (pts-gate-lab.mjs proxy). Dừng khi stdin đóng.
var upstream = new HttpClient { BaseAddress = new Uri(args[0]) };
var builder = WebApplication.CreateSlimBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
var app = builder.Build();

app.MapGet("/segment", async context =>
{
    using var response = await upstream.GetAsync(
        "/segment", HttpCompletionOption.ResponseHeadersRead, context.RequestAborted);
    context.Response.ContentType = "video/mp4";
    context.Response.ContentLength = response.Content.Headers.ContentLength;
    await response.Content.CopyToAsync(context.Response.Body, context.RequestAborted);
});
// Số nguyên để định dạng không phụ thuộc locale của máy.
app.MapGet("/stats", () => Results.Text(
    $$"""{"cpuMs":{{(long)Environment.CpuUsage.TotalTime.TotalMilliseconds}},"wallMs":{{Environment.TickCount64}},"workingSetBytes":{{Environment.WorkingSet}}}""",
    "application/json"));

_ = Task.Run(async () =>
{
    await Console.In.ReadToEndAsync();
    await app.StopAsync();
});
await app.RunAsync();
