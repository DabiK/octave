def invoice(cents, member):
    discounted = cents * (90 if member else 100) // 100
    return discounted + discounted * 20 // 100


def receipt(cents, member):
    discounted = cents * (90 if member else 100) // 100
    return f"Total : {discounted + discounted * 20 // 100} centimes"
