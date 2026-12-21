FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY Directory.Build.props Beko.slnx ./
COPY Beko.Server/Beko.Server.csproj Beko.Server/
RUN dotnet restore Beko.Server/Beko.Server.csproj
COPY Beko.Server/ Beko.Server/
RUN dotnet publish Beko.Server/Beko.Server.csproj -c Release --no-restore -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /out .
ENV ASPNETCORE_HTTP_PORTS=5080
ENV BEKO_DB_PATH=/data/beko.db
# Volume chứa beko.db (docs/adr/0002-sqlite-for-coordinator-state.md); volume mới nhận quyền của thư mục này.
RUN mkdir /data && chown $APP_UID /data
EXPOSE 5080
USER $APP_UID
ENTRYPOINT ["dotnet", "Beko.Server.dll"]
