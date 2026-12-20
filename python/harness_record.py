"""Facades return dictionaries that also support attribute access."""


class Record(dict):
    """A harness result. r.field and r['field'] read the same value.

    r.keys() lists the fields. r.to_dict() returns plain dictionaries.
    Use brackets for names that match a dict method or Python keyword, such as r['items'] or r['from'].
    The representation includes full values. The cell preview limits how much enters the context.
    """
    __slots__ = ()
    _extra_fields = ()

    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError:
            fields = ', '.join(str(key) for key in (*self, *self._extra_fields)) or 'none'
            raise AttributeError(f'{type(self).__name__} has no field {name!r}. Available fields: {fields}.') from None

    def __setattr__(self, name, value):
        self[name] = value

    def __delattr__(self, name):
        try:
            del self[name]
        except KeyError:
            raise AttributeError(name) from None

    def __dir__(self):
        return [*super().__dir__(), *(key for key in self if isinstance(key, str) and key.isidentifier())]

    def __repr__(self):
        fields = ', '.join(f'{key}={value!r}' for key, value in self.items())
        return f'{type(self).__name__}({fields})'

    def to_dict(self):
        """Return a copy using plain dictionaries and lists."""
        return _plain(self)


def record(value):
    """Convert host dictionaries to Record objects recursively through lists. Keep other values unchanged."""
    if isinstance(value, dict):
        return Record((key, record(item)) for key, item in value.items())
    if isinstance(value, (list, tuple)):
        return [record(item) for item in value]
    return value


def _plain(value):
    if isinstance(value, dict):
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    return value
