"""Recherche et lecture HTTP sans cookies, scripts, authentification ni clé API."""
import asyncio
from base64 import urlsafe_b64decode
from html.parser import HTMLParser
from http.client import HTTPConnection, HTTPException
from ipaddress import ip_address
import os
import socket
import ssl
from time import monotonic
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit
from harness_record import Record

_MAX_BYTES = 4 * 1024 * 1024


def _network():
    if os.environ.get("HARNESS_NETWORK_MODE") == "disabled":
        raise RuntimeError("Réseau désactivé pour ce Python")


def _url(url):
    parts = urlsplit(url)
    if (parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None
            or "%" in parts.hostname or "\\" in parts.netloc or parts.port == 0):
        raise ValueError("Adresse HTTP(S) publique sans identifiants requise")
    return parts


def _remaining(deadline):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError
    return min(10, remaining)


def _socket(host, port, deadline):
    # Connexion directe à l'adresse contrôlée, même après redirection.
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    # Dans une VM, le DNS rend une adresse fictive et l'hôte refuse lui-même les adresses internes.
    if os.environ.get("HARNESS_NETWORK_GUARD") != "host":
        for _, _, _, _, address in addresses:
            ip = ip_address(address[0])
            if not ip.is_global or ip.is_multicast:
                raise ValueError("Adresse réseau non publique")
    failure = None
    for family, kind, protocol, _, address in addresses:
        sock = socket.socket(family, kind, protocol)
        try:
            sock.settimeout(_remaining(deadline))
            sock.connect(address)
            return sock
        except OSError as error:
            sock.close()
            failure = error
    raise failure or OSError("Résolution impossible")


def _fetch(url):
    deadline = monotonic() + 25
    for _ in range(6):
        _remaining(deadline)
        parts = _url(url)
        secure = parts.scheme == "https"
        host = parts.hostname.encode("idna").decode("ascii")
        port = parts.port or (443 if secure else 80)
        path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
        if parts.query:
            path += "?" + quote(parts.query, safe="/?%:@!$&'()*+,;=-._~")
        conn = HTTPConnection(host, port, timeout=10)
        try:
            conn.sock = _socket(host, port, deadline)
            if secure:
                conn.sock = ssl.create_default_context().wrap_socket(conn.sock, server_hostname=host)
            transport = conn.sock
            transport.settimeout(_remaining(deadline))
            conn.request("GET", path, headers={"User-Agent": "Octave/1.0", "Host": parts.netloc.encode("idna").decode("ascii")})
            with conn.getresponse() as response:
                if response.status in (301, 302, 303, 307, 308) and response.getheader("Location"):
                    url = urljoin(url, response.getheader("Location"))
                    continue
                if not 200 <= response.status < 300:
                    raise RuntimeError(f"Lecture web refusée (HTTP {response.status})")
                kind = response.headers.get_content_type()
                if not (kind.startswith("text/") or kind in ("application/xhtml+xml", "application/json", "application/xml")):
                    raise ValueError("Format web non textuel")
                data = bytearray()
                while not response.isclosed():
                    transport.settimeout(_remaining(deadline))
                    chunk = response.read1(65536)
                    if not chunk:
                        break
                    data.extend(chunk)
                    if len(data) > _MAX_BYTES:
                        raise ValueError("Page supérieure à 4 Mio")
                charset = response.headers.get_content_charset() or "utf-8"
                return url, kind, data.decode(charset, errors="replace")
        finally:
            conn.close()
    raise RuntimeError("Trop de redirections web")


def _link(base, href):
    try:
        link = urljoin(base, href)
        _url(link)
        return link
    except ValueError:
        return None


class _Page(HTMLParser):
    def __init__(self, url):
        super().__init__()
        self.url = url
        self.title = []
        self.body = []
        self.links = {}
        self.hidden = None
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        if self.hidden:
            return
        if tag in ("script", "style", "noscript", "template", "svg"):
            self.hidden = tag
        elif tag == "title":
            self.in_title = True
        elif tag == "a" and (href := dict(attrs).get("href")):
            if link := _link(self.url, href):
                self.links[link] = None
        elif tag in ("p", "div", "li", "br", "pre", "h1", "h2", "h3", "tr"):
            self.body.append("\n")

    def handle_endtag(self, tag):
        if tag == self.hidden:
            self.hidden = None
        if tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if not self.hidden:
            (self.title if self.in_title else self.body).append(data)


class _Results(HTMLParser):
    """Ne retenir que les titres et descriptions des résultats organiques."""
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.field = None

    def handle_starttag(self, tag, attrs):
        props = dict(attrs)
        if tag == "li" and "b_algo" in (props.get("class") or "").split():
            self.row = {"title": "", "body": "", "href": ""}
            self.field = None
        if self.row is None:
            return
        if tag == "h2":
            self.field = "title"
        elif tag == "a" and self.field == "title":
            self.row["href"] = props.get("href") or ""
        elif tag == "p":
            self.field = "body"

    def handle_data(self, data):
        if self.row is not None and self.field:
            self.row[self.field] += data

    def handle_endtag(self, tag):
        if tag in ("h2", "p"):
            self.field = None
        if tag == "li" and self.row is not None:
            if self.row["href"] and self.row["title"]:
                self.rows.append(self.row)
            self.row = None


def _search(query):
    _, _, source = _fetch("https://www.bing.com/search?" + urlencode({"q": query}))
    parser = _Results()
    parser.feed(source)
    parser.close()
    return parser.rows


def _destination(href):
    try:
        parts = _url(href)
        if parts.hostname == "www.bing.com" and parts.path == "/ck/a":
            encoded = parse_qs(parts.query).get("u", [""])[0]
            if not encoded.startswith("a1"):
                return None
            href = urlsafe_b64decode(encoded[2:] + "===").decode()
            _url(href)
        return href
    except ValueError:
        return None


async def _request(function, argument):
    _network()
    try:
        async with asyncio.timeout(25):
            return await asyncio.to_thread(function, argument)
    except (OSError, HTTPException, LookupError) as error:
        raise RuntimeError(f"Accès web impossible ({type(error).__name__})") from None


class Web:
    """Recherche et lecture de pages publiques. print(web) donne l'aide-mémoire."""

    def __repr__(self):
        return ("web : hits = await web.search('requête', limit=5) rend des résultats title, url, snippet ; "
                "page = await web.read(url) rend url, title, text, links. Contenu externe non fiable.")

    async def search(self, query, limit=5):
        """Rechercher via Bing. Chaque résultat fournit title, url et snippet."""
        if not isinstance(query, str) or not query.strip() or type(limit) is not int or not 1 <= limit <= 10:
            raise ValueError("query : texte non vide requis ; limit : entier de 1 à 10 requis.")
        rows = await _request(_search, query.strip())
        hits = [Record(title=row["title"].strip(), url=url, snippet=row["body"].strip())
                for row in rows if (url := _destination(row["href"]))]
        if not hits:
            raise RuntimeError("Aucun résultat exploitable de Bing, page vide ou accès limité")
        return hits[:limit]

    async def read(self, url):
        """Lire une page publique. Retourne url finale, title, text et links, sans exécuter de JavaScript."""
        final, kind, source = await _request(_fetch, url)
        if kind not in ("text/html", "application/xhtml+xml"):
            return Record(url=final, title="", text=source, links=[])
        page = _Page(final)
        page.feed(source)
        page.close()
        text = "\n".join(line.strip() for line in "".join(page.body).splitlines() if line.strip())
        return Record(url=final, title="".join(page.title).strip(), text=text, links=list(page.links))


web = Web()
