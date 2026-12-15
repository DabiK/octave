"""Forme commune des retours des façades : un dictionnaire lisible aussi par attribut."""


class Record(dict):
    """Retour d'une façade du harness. r.champ et r['champ'] lisent la même valeur.

    r.keys() liste les champs, r.to_dict() rend des dictionnaires ordinaires.
    Un champ homonyme d'une méthode de dict (items, keys, values…) ou d'un mot-clé Python (from…) se lit par r['from'].
    L'affichage montre les valeurs entières : l'aperçu de la cellule borne ce qui entre dans le contexte.
    """
    __slots__ = ()
    _extra_fields = ()

    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError:
            fields = ', '.join(str(key) for key in (*self, *self._extra_fields)) or 'aucun'
            raise AttributeError(f'{type(self).__name__} sans champ {name!r}. Champs disponibles : {fields}.') from None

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
        """Rendre une copie en dictionnaires et listes ordinaires."""
        return _plain(self)


def record(value):
    """Convertir un retour de l'hôte : dictionnaires en Record, listes parcourues, le reste inchangé."""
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
