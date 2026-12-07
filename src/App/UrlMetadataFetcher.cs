using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace MemoV2
{
    internal static class UrlMetadataFetcher
    {
        const int MaxRedirects = 3;
        const int MaxBytes = 65536;

        public static bool IsBlockedIp(IPAddress ip)
        {
            if (ip == null) return true;
            if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
            if (IPAddress.IsLoopback(ip) || IPAddress.Any.Equals(ip) || IPAddress.IPv6Any.Equals(ip)) return true;

            byte[] b = ip.GetAddressBytes();
            if (ip.AddressFamily == AddressFamily.InterNetwork && b.Length == 4)
            {
                if (b[0] == 0) return true;                                     // 0.0.0.0/8
                if (b[0] == 10) return true;                                    // 10.0.0.0/8
                if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;      // 100.64.0.0/10 (CGNAT)
                if (b[0] == 127) return true;                                   // 127.0.0.0/8
                if (b[0] == 169 && b[1] == 254) return true;                    // 169.254.0.0/16 (Link-local / Cloud metadata)
                if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;       // 172.16.0.0/12
                if (b[0] == 192 && b[1] == 168) return true;                    // 192.168.0.0/16
                if (b[0] >= 224) return true;                                   // Multicast & reserved
                return false;
            }
            if (ip.AddressFamily == AddressFamily.InterNetworkV6 && b.Length == 16)
            {
                if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast) return true;
                if ((b[0] & 0xFE) == 0xFC) return true;                         // fc00::/7 Unique local
                return false;
            }
            return true;
        }

        public static bool IsSafePublicHttpUri(Uri uri)
        {
            if (uri == null || !uri.IsAbsoluteUri) return false;
            if (!string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                return false;
            if (string.IsNullOrWhiteSpace(uri.Host)) return false;
            if (string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase) ||
                uri.Host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase))
                return false;

            IPAddress literal;
            if (IPAddress.TryParse(uri.Host, out literal))
            {
                return !IsBlockedIp(literal);
            }

            try
            {
                IPAddress[] addrs = Dns.GetHostAddresses(uri.Host);
                if (addrs == null || addrs.Length == 0) return false;
                foreach (IPAddress ip in addrs)
                {
                    if (IsBlockedIp(ip)) return false;
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        public static Dictionary<string, object> Fetch(string url)
        {
            Dictionary<string, object> meta = new Dictionary<string, object>();
            meta["url"] = url ?? "";
            Uri currentUri;
            string host = url ?? "";
            if (Uri.TryCreate(url ?? "", UriKind.Absolute, out currentUri))
                host = currentUri.Host;
            meta["host"] = host;
            meta["title"] = host;
            meta["desc"] = "";

            if (currentUri == null || !IsSafePublicHttpUri(currentUri)) return meta;

            try
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                for (int hop = 0; hop <= MaxRedirects; hop++)
                {
                    if (!IsSafePublicHttpUri(currentUri)) return meta;
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(currentUri);
                    req.Method = "GET";
                    req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
                    req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
                    req.Timeout = 4500;
                    req.ReadWriteTimeout = 4500;
                    req.AllowAutoRedirect = false;

                    HttpWebResponse resp = null;
                    try
                    {
                        resp = (HttpWebResponse)req.GetResponse();
                    }
                    catch (WebException wex)
                    {
                        resp = wex.Response as HttpWebResponse;
                        if (resp == null) return meta;
                    }

                    using (resp)
                    {
                        int code = (int)resp.StatusCode;
                        if (code >= 300 && code < 400)
                        {
                            string loc = resp.Headers["Location"];
                            Uri nextUri;
                            if (string.IsNullOrWhiteSpace(loc) || !Uri.TryCreate(currentUri, loc, out nextUri)) return meta;
                            currentUri = nextUri;
                            meta["host"] = currentUri.Host;
                            continue;
                        }
                        if (code < 200 || code >= 300) return meta;

                        using (Stream s = resp.GetResponseStream())
                        {
                            if (s == null) return meta;
                            byte[] buf = new byte[MaxBytes];
                            int total = 0;
                            while (total < buf.Length)
                            {
                                int r = s.Read(buf, total, buf.Length - total);
                                if (r <= 0) break;
                                total += r;
                            }
                            string html = DecodeHtmlBytes(buf, total, resp.CharacterSet);
                            ExtractHtmlMeta(html, meta);
                        }
                        return meta;
                    }
                }
            }
            catch { }

            return meta;
        }

        public static string DecodeHtmlBytes(byte[] buf, int length, string headerCharset)
        {
            Encoding enc = ResolveEncoding(headerCharset);
            if (enc == null)
            {
                string asciiHead = Encoding.ASCII.GetString(buf, 0, Math.Min(length, 2048));
                Match cm = Regex.Match(asciiHead, @"<meta[^>]+charset\s*=\s*[""']?\s*([a-zA-Z0-9._-]+)", RegexOptions.IgnoreCase);
                if (cm.Success) enc = ResolveEncoding(cm.Groups[1].Value);
            }
            return (enc ?? Encoding.UTF8).GetString(buf, 0, length);
        }

        static Encoding ResolveEncoding(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return null;
            string clean = name.Trim().Trim('"', '\'');
            if (string.Equals(clean, "gb2312", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(clean, "gbk", StringComparison.OrdinalIgnoreCase))
                clean = "gb18030";
            try { return Encoding.GetEncoding(clean); }
            catch { return null; }
        }

        public static void ExtractHtmlMeta(string html, Dictionary<string, object> meta)
        {
            if (string.IsNullOrEmpty(html)) return;
            string title = FindMetaContent(html, "property", "og:title");
            if (string.IsNullOrEmpty(title))
            {
                Match mTitle = Regex.Match(html, @"<title[^>]*>([\s\S]*?)</title>", RegexOptions.IgnoreCase);
                if (mTitle.Success) title = mTitle.Groups[1].Value;
            }
            if (!string.IsNullOrEmpty(title))
            {
                string t = WebUtility.HtmlDecode(Regex.Replace(title, @"\s+", " ").Trim());
                if (!string.IsNullOrEmpty(t)) meta["title"] = t.Length > 100 ? t.Substring(0, 100) : t;
            }

            string desc = FindMetaContent(html, "property", "og:description");
            if (string.IsNullOrEmpty(desc)) desc = FindMetaContent(html, "name", "description");
            if (!string.IsNullOrEmpty(desc))
            {
                string d = WebUtility.HtmlDecode(Regex.Replace(desc, @"\s+", " ").Trim());
                meta["desc"] = d.Length > 140 ? d.Substring(0, 140) : d;
            }
        }

        static string FindMetaContent(string html, string keyAttr, string keyVal)
        {
            foreach (Match tag in Regex.Matches(html, @"<meta\b[^>]+>", RegexOptions.IgnoreCase))
            {
                string raw = tag.Value;
                Match km = Regex.Match(raw, @"\b" + keyAttr + @"\s*=\s*(?:""([^""]*)""|'([^']*)')", RegexOptions.IgnoreCase);
                if (!km.Success) continue;
                string actualKey = km.Groups[1].Success ? km.Groups[1].Value : km.Groups[2].Value;
                if (!string.Equals(actualKey.Trim(), keyVal, StringComparison.OrdinalIgnoreCase)) continue;
                Match cm = Regex.Match(raw, @"\bcontent\s*=\s*(?:""([^""]*)""|'([^']*)')", RegexOptions.IgnoreCase);
                if (cm.Success) return cm.Groups[1].Success ? cm.Groups[1].Value : cm.Groups[2].Value;
            }
            return null;
        }
    }
}
